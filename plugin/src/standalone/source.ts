import { constants, type BigIntStats } from 'node:fs';
import { homedir } from 'node:os';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { BOUNDS, StandaloneError, hash, isDigest, validPath, validDocumentPath } from './contracts';
import { attachmentSourceByteLimit } from './document-formats';
import {
  versionProof,
  verifiedOriginalRead,
  type OriginalVersionProof,
  type DescriptorLifecycleProof,
  type VerifiedOriginalRead,
} from './source-proof';
import { observeMarkdownInventory, type CompleteMarkdownInventory } from './source-inventory';
import { observeVersionHints } from './source-version-hints';
import { regularOriginal, sameVersion, versionFields } from './source-stat';
export type {
  OriginalVersionProof,
  DescriptorLifecycleProof,
  VerifiedOriginalRead,
} from './source-proof';
import {
  captureHardSearchScope,
  liveRevocationSignal,
  validHardScopePath,
  type HardSearchScope,
  type RevocableHardSearchScope,
} from './hard-search-scope';

export interface SourceProvider {
  readonly rootId: string;
  /** Optional immutable hard scope captured by the source owner. */
  readonly hardSearchScope?: HardSearchScope;
  list(): Promise<string[]>;
  versionHints(paths: readonly string[]): Promise<string[]>;
  read(path: string): Promise<Uint8Array>;
  /** Optional stronger descriptor-bound read; consumers requiring it fail closed if absent. */
  readVerifiedOriginal?(path: string): Promise<VerifiedOriginalRead>;
}
/** Shared validation of descriptor-bound bytes before policy interpretation. */
export function verifiedOriginalDigest(
  observed: VerifiedOriginalRead,
  rootId: string,
  sourceId: string,
  expectedSha256?: string,
): string {
  const { bytes, proof } = observed,
    v = proof?.version;
  const maximum = attachmentSourceByteLimit(sourceId) ?? BOUNDS.fileBytes;
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > maximum ||
    !v ||
    v.rootId !== rootId ||
    v.sourceId !== sourceId ||
    (expectedSha256 !== undefined && v.sha256 !== expectedSha256) ||
    !isDigest(v.versionId) ||
    !isDigest(proof.stableIdentity) ||
    hash(bytes) !== v.sha256
  )
    throw new StandaloneError('SOURCE_CHANGED');
  return hash(JSON.stringify([v.rootId, v.sourceId, v.sha256, v.versionId, proof.stableIdentity]));
}
/**
 * A bounded, fail-closed observation for future lifecycle baseline work.
 * This is intentionally not SourceProvider.list(): Basic indexing keeps its
 * native enumeration contract and does not claim this stronger observation.
 */
export type { CompleteMarkdownInventory } from './source-inventory';
// FileSystemAdapter.getBasePath() supplies the trusted authoritative root.
// Node descriptor reads are deliberately not Vault.cachedRead: the cache may be stale
// and that API does not permit a byte bound prior to allocation.
export class BoundedVaultReader implements SourceProvider {
  readonly rootId: string;
  // Exact reader-local physical I/O, not another scope authority. A scope
  // abort cannot recall a submitted descriptor operation or metadata batch.
  private physical?: { count: number; drain: Promise<void>; finish: () => void };
  private constructor(
    private readonly root: string,
    private readonly device: number,
    private readonly inode: number,
    private readonly enumeration: () => string[],
    private readonly searchScope?: HardSearchScope,
    private readonly liveScope?: RevocableHardSearchScope,
    private readonly attachments = false,
  ) {
    this.rootId = hash(JSON.stringify([this.root, device, inode]));
  }
  static async open(
    root: string,
    enumerate: () => string[],
    scopeConfig?: unknown,
  ): Promise<BoundedVaultReader> {
    const scope = scopeConfig === undefined ? undefined : captureHardSearchScope(scopeConfig);
    return this.openScoped(root, enumerate, scope);
  }
  /** Host-only factory: the caller retains ownership of the captured lease. */
  static async openWithScope(
    root: string,
    enumerate: () => string[],
    scope: RevocableHardSearchScope,
    attachments = false,
  ): Promise<BoundedVaultReader> {
    if (!scope.current()) throw new StandaloneError('SEARCH_SCOPE_INVALID');
    try {
      return await this.openScoped(root, enumerate, scope, scope, attachments);
    } finally {
      if (!scope.current()) throw new StandaloneError('SEARCH_SCOPE_INVALID');
    }
  }
  private static async openScoped(
    root: string,
    enumerate: () => string[],
    scope?: HardSearchScope,
    liveScope?: RevocableHardSearchScope,
    attachments = false,
  ): Promise<BoundedVaultReader> {
    if (!isAbsolute(root)) throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
    const absolute = resolve(root);
    try {
      const info = await lstat(absolute);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
      const canonical = await realpath(absolute);
      if (canonical !== absolute) throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
      return new BoundedVaultReader(
        absolute,
        info.dev,
        info.ino,
        enumerate,
        scope,
        liveScope,
        attachments,
      );
    } catch {
      throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
    }
  }
  get hardSearchScope(): HardSearchScope | undefined {
    return this.searchScope;
  }
  /** Called by the host only after revoking this exact native lease. */
  drainRetired(): Promise<void> {
    if (!this.liveScope || liveRevocationSignal(this.liveScope.retirementSignal))
      return Promise.reject(new StandaloneError('LIFECYCLE_INVALID'));
    return this.physical?.drain ?? Promise.resolve();
  }
  private trackScopeIO<T>(action: () => Promise<T>): Promise<T> {
    if (!this.liveScope) return action();
    if (!liveRevocationSignal(this.liveScope.retirementSignal))
      return Promise.reject(new StandaloneError('SEARCH_SCOPE_INVALID'));
    if (!this.physical) {
      let finish!: () => void;
      const drain = new Promise<void>((resolve) => {
        finish = resolve;
      });
      this.physical = { count: 0, drain, finish };
    }
    const slot = this.physical;
    slot.count++;
    const release = () => {
      if (--slot.count === 0) {
        if (this.physical === slot) this.physical = undefined;
        slot.finish();
      }
    };
    try {
      return action().finally(release);
    } catch (error) {
      release();
      return Promise.reject(error);
    }
  }
  /** Recheck at settlement, including rejection, so revoked authority takes precedence. */
  private checkScope(): void {
    if (this.liveScope && !this.liveScope.current())
      throw new StandaloneError('SEARCH_SCOPE_INVALID');
  }
  private allowsScope(path: string): boolean {
    this.checkScope();
    const allowed = this.liveScope
      ? this.liveScope.allows(path)
      : !this.searchScope?.hasExclusions || this.searchScope.allows(path);
    this.checkScope();
    return allowed;
  }
  private requireScope(path: string): void {
    if (!this.allowsScope(path)) throw new StandaloneError('SEARCH_SCOPE_RESTRICTED');
  }
  /** Synchronous adapter-path fence; descriptor reads still authenticate root identity. */
  matchesRootPath(root: string): boolean {
    return isAbsolute(root) && resolve(root) === this.root;
  }
  private async rootCheck(): Promise<void> {
    try {
      const info = await lstat(this.root);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.dev !== this.device ||
        info.ino !== this.inode ||
        (await realpath(this.root)) !== this.root
      )
        throw new StandaloneError('VAULT_IDENTITY_CHANGED');
    } catch {
      throw new StandaloneError('VAULT_IDENTITY_CHANGED');
    }
  }
  list(): Promise<string[]> {
    return this.trackScopeIO(() => this.listScoped());
  }
  private async listScoped(): Promise<string[]> {
    try {
      this.checkScope();
      await this.rootCheck();
      this.checkScope();
      const files = this.enumeration();
      this.checkScope();
      if (!Array.isArray(files) || files.length > BOUNDS.practicalSources)
        throw new StandaloneError('SOURCE_LIMIT');
      if (
        !files.every(this.attachments ? validDocumentPath : validPath) ||
        new Set(files).size !== files.length
      )
        throw new StandaloneError('SOURCE_REJECTED');
      if (
        (this.liveScope || this.searchScope?.hasExclusions) &&
        ![...files].every(validHardScopePath)
      )
        throw new StandaloneError('SOURCE_REJECTED');
      const allowed = files.filter((path) => this.allowsScope(path)).sort();
      return allowed;
    } finally {
      this.checkScope();
    }
  }
  /**
   * Observe the canonical supported Markdown domain (visible paths only).
   * Dot-prefixed subtrees and regular non-Markdown attachments are explicitly
   * outside this domain. An unsafe or unsupported visible path denies the
   * observation. This is not a filesystem snapshot or admission authority.
   */
  async completeMarkdownInventory(signal?: AbortSignal): Promise<CompleteMarkdownInventory> {
    // Never reinterpret a restricted search domain as the historical full-vault lifecycle proof.
    this.checkScope();
    if (this.attachments || this.liveScope || this.searchScope?.hasExclusions)
      throw new StandaloneError('SEARCH_SCOPE_RESTRICTED');
    return observeMarkdownInventory(
      {
        root: this.root,
        rootId: this.rootId,
        device: this.device,
        inode: this.inode,
        enumerate: () => this.enumeration(),
        rootCheck: () => this.rootCheck(),
        readLifecycleProof: (path) => this.readLifecycleProof(path),
      },
      signal,
    );
  }
  // Cheap authoritative metadata check for *all* enumerated notes on search.
  // The opaque hints are never evidence: a bounded full SHA-256 audit still runs
  // periodically, and returned evidence always gets a fresh byte-level rehash.
  versionHints(paths: readonly string[]): Promise<string[]> {
    return this.trackScopeIO(() => this.hintsScoped(paths));
  }
  private hintsScoped(paths: readonly string[]): Promise<string[]> {
    return observeVersionHints(
      {
        root: this.root,
        attachments: this.attachments,
        checkScope: () => this.checkScope(),
        requireScope: (path) => this.requireScope(path),
        rootCheck: () => this.rootCheck(),
      },
      paths,
    );
  }
  read(relative: string): Promise<Uint8Array> {
    return this.projectOriginal(relative, (observed) => observed.bytes);
  }
  // This is an observed original version, not lifecycle admission or authority.
  readVersionProof(relative: string): Promise<OriginalVersionProof> {
    return this.projectOriginal(relative, (observed) =>
      versionProof(this.rootId, relative, observed),
    );
  }
  /** One protected descriptor read supplies both version and stable identity. */
  async readLifecycleProof(relative: string): Promise<DescriptorLifecycleProof> {
    try {
      const observed = await this.readVerifiedOriginal(relative);
      this.requireScope(relative);
      return observed.proof;
    } finally {
      this.checkScope();
    }
  }
  /** Read content and descriptor proof from the same protected observation, without ledger admission. */
  readVerifiedOriginal(relative: string): Promise<VerifiedOriginalRead> {
    return this.projectOriginal(relative, (observed) =>
      verifiedOriginalRead(this.rootId, relative, observed),
    );
  }
  private async projectOriginal<T>(
    relative: string,
    project: (observed: { bytes: Uint8Array; version: string[]; info: BigIntStats }) => T,
  ): Promise<T> {
    try {
      const observed = await this.readOriginal(relative);
      this.requireScope(relative);
      return project(observed);
    } finally {
      this.checkScope();
    }
  }
  private readOriginal(
    relative: string,
  ): Promise<{ bytes: Uint8Array; version: string[]; info: BigIntStats }> {
    return this.trackScopeIO(() => this.readScopedOriginal(relative));
  }
  private async readScopedOriginal(
    relative: string,
  ): Promise<{ bytes: Uint8Array; version: string[]; info: BigIntStats }> {
    try {
      this.checkScope();
      if (!(this.attachments ? validDocumentPath(relative) : validPath(relative)))
        throw new StandaloneError('SOURCE_REJECTED');
      this.requireScope(relative);
      const observed = await this.readDescriptor(relative);
      this.requireScope(relative);
      return observed;
    } finally {
      this.checkScope();
    }
  }
  private requireOriginalSize(relative: string, opened: BigIntStats): number {
    const maximum = validPath(relative)
      ? BOUNDS.fileBytes
      : this.attachments
        ? (attachmentSourceByteLimit(relative) ?? 0)
        : 0;
    if (!maximum || !regularOriginal(opened) || opened.size > BigInt(maximum) || opened.size < 0n)
      throw new StandaloneError('SOURCE_REJECTED');
    return maximum;
  }

  private async readBoundedBytes(
    handle: Awaited<ReturnType<typeof open>>,
    relative: string,
    opened: BigIntStats,
  ): Promise<{ bytes: Buffer; count: number }> {
    const bytes = Buffer.allocUnsafe(Number(opened.size) + 1);
    let count = 0;
    while (count < bytes.length) {
      this.requireScope(relative);
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    return { bytes, count };
  }

  private async readDescriptor(
    relative: string,
  ): Promise<{ bytes: Uint8Array; version: string[]; info: BigIntStats }> {
    const parts = relative.split('/');
    // Linux descriptor-anchored walk forbids redirecting an ancestor via symlink.
    const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    let rootDirectory: Awaited<ReturnType<typeof open>> | undefined;
    let directory: Awaited<ReturnType<typeof open>> | undefined;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    let finalDirectory: Awaited<ReturnType<typeof open>> | undefined;
    try {
      try {
        rootDirectory = await open(this.root, directoryFlags);
        directory = rootDirectory;
        this.checkScope();
        const rootInfo = await rootDirectory.stat();
        if (!rootInfo.isDirectory() || rootInfo.dev !== this.device || rootInfo.ino !== this.inode)
          throw new StandaloneError('VAULT_IDENTITY_CHANGED');
        this.checkScope();
        await this.rootCheck();
      } catch {
        this.checkScope();
        throw new StandaloneError('VAULT_IDENTITY_CHANGED');
      }
      for (const part of parts.slice(0, -1)) {
        this.checkScope();
        const child = await open('/proc/self/fd/' + directory.fd + '/' + part, directoryFlags);
        const previous = directory;
        directory = child;
        if (previous !== rootDirectory) await previous.close();
      }
      this.requireScope(relative);
      handle = await open(
        '/proc/self/fd/' + directory.fd + '/' + parts[parts.length - 1]!,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      this.checkScope();
      const opened = await handle.stat({ bigint: true });
      const maximum = this.requireOriginalSize(relative, opened);
      const { bytes, count } = await this.readBoundedBytes(handle, relative, opened);
      this.requireScope(relative);
      if (count > maximum) throw new StandaloneError('SOURCE_LIMIT');
      const target = join(this.root, ...parts);
      // The opened parent can be moved outside the root during the read.
      // Rewalk nested ancestry without following any substituted symlink.
      // For a root-level note the initial root descriptor is still anchored.
      for (const part of parts.slice(0, -1)) {
        const parent = finalDirectory ?? rootDirectory;
        const child = await open('/proc/self/fd/' + parent.fd + '/' + part, directoryFlags);
        const previous = finalDirectory;
        finalDirectory = child;
        await previous?.close();
      }
      const finalParent = finalDirectory ?? directory;
      const pathAfter = await lstat(
        '/proc/self/fd/' + finalParent.fd + '/' + parts[parts.length - 1]!,
        { bigint: true },
      );
      await this.rootCheck();
      const after = await handle.stat({ bigint: true });
      // Linux procfs reports the actual descriptor path, not the caller's
      // pathname alias. An observed escaped, removed or replaced path denies.
      if (
        after.size !== BigInt(count) ||
        !sameVersion(opened, after) ||
        !sameVersion(opened, pathAfter) ||
        (await readlink('/proc/self/fd/' + handle.fd)) !== target
      )
        throw new StandaloneError('SOURCE_CHANGED');
      return { bytes: bytes.subarray(0, count), version: versionFields(opened), info: opened };
    } catch (cause) {
      this.checkScope();
      if (cause instanceof StandaloneError) throw cause;
      // ENOTDIR/ELOOP from descriptor traversal is an explicit denied source,
      // never an untyped filesystem error or a fallback to pathname reading.
      await this.rootCheck();
      throw new StandaloneError('SOURCE_REJECTED');
    } finally {
      try {
        await handle?.close();
      } finally {
        try {
          await finalDirectory?.close();
        } finally {
          try {
            if (directory !== rootDirectory) await directory?.close();
          } finally {
            await rootDirectory?.close();
          }
        }
      }
    }
  }
}
// Linux first: plugin-managed *host-local* durable storage, not .obsidian.
// No independent service or install. Obsidian Sync normally tracks the Vault,
// not XDG_DATA_HOME, so original excerpts are not copied by Vault settings sync.
export function privateIndexPath(root: string, rootId: string, pluginId: string): string {
  if (!isDigest(rootId) || !/^[a-z0-9-]+$/.test(pluginId) || !isAbsolute(root))
    throw new StandaloneError('CACHE_PATH_INVALID');
  const xdg = process.env.XDG_DATA_HOME;
  const data = xdg && isAbsolute(xdg) ? resolve(xdg) : join(homedir(), '.local', 'share');
  const path = resolve(
    join(data, 'obsidian-knowledge-search', 'plugins', pluginId, rootId, 'index'),
  );
  const vault = resolve(root);
  if (path === vault || path.startsWith(vault + sep))
    throw new StandaloneError('CACHE_PATH_INVALID');
  return path;
}
