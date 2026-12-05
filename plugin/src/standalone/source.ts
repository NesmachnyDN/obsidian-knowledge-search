import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readlink, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { StandaloneError, hash, validPath, validDocumentPath } from './contracts';
import {
  versionProof,
  verifiedOriginalRead,
  type DescriptorObservation,
  type OriginalVersionProof,
  type DescriptorLifecycleProof,
  type VerifiedOriginalRead,
} from './source-proof';
import {
  observeMarkdownInventory,
  validateSearchEnumeration,
  type CompleteMarkdownInventory,
} from './source-inventory';
import { observeVersionHints } from './source-version-hints';
import { requireOriginalSize, sameVersion, versionFields } from './source-stat';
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
export { verifiedOriginalDigest } from './source-proof';
/**
 * A bounded, fail-closed observation for future lifecycle baseline work.
 * This is intentionally not SourceProvider.list(): Basic indexing keeps its
 * native enumeration contract and does not claim this stronger observation.
 */
export type { CompleteMarkdownInventory } from './source-inventory';
// Only the reader can acquire, use or release these exact per-read resources.
type ReadDescriptors = {
  root?: FileHandle;
  parent?: FileHandle;
  file?: FileHandle;
  recheckedParent?: FileHandle;
};
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

// FileSystemAdapter.getBasePath() supplies the trusted authoritative root.
// Node descriptor reads are deliberately not Vault.cachedRead: the cache may be stale
// and that API does not permit a byte bound prior to allocation.
export class BoundedVaultReader implements SourceProvider {
  readonly rootId: string;
  // Exact reader-local physical I/O, not another scope authority. A scope
  // abort cannot recall a submitted descriptor operation or metadata batch.
  private physical?: {
    count: number;
    drain: Promise<void>;
    finish: () => void;
  };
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
      this.checkScope();
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.dev !== this.device ||
        info.ino !== this.inode ||
        (await realpath(this.root)) !== this.root
      )
        throw new StandaloneError('VAULT_IDENTITY_CHANGED');
      this.checkScope();
    } catch {
      this.checkScope();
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
      validateSearchEnumeration(files, this.attachments);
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
    project: (observed: DescriptorObservation) => T,
  ): Promise<T> {
    try {
      const observed = await this.readOriginal(relative);
      this.requireScope(relative);
      return project(observed);
    } finally {
      this.checkScope();
    }
  }
  private readOriginal(relative: string): Promise<DescriptorObservation> {
    return this.trackScopeIO(() => this.readScopedOriginal(relative));
  }
  private async readScopedOriginal(relative: string): Promise<DescriptorObservation> {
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
  private readDescriptor(relative: string): Promise<DescriptorObservation> {
    return readDescriptorTransaction(
      {
        root: this.root,
        device: this.device,
        inode: this.inode,
        attachments: this.attachments,
        checkScope: () => this.checkScope(),
        requireScope: (path) => this.requireScope(path),
        rootCheck: () => this.rootCheck(),
      },
      relative,
    );
  }
}

/** Private capability supplied only inside BoundedVaultReader's physical I/O lease. */
type DescriptorReadAuthority = Readonly<{
  root: string;
  device: number;
  inode: number;
  attachments: boolean;
  checkScope(): void;
  requireScope(relative: string): void;
  rootCheck(): Promise<void>;
}>;

async function readBoundedBytes(
  authority: DescriptorReadAuthority,
  handle: Awaited<ReturnType<typeof open>>,
  relative: string,
  opened: BigIntStats,
): Promise<{ bytes: Buffer; count: number }> {
  const bytes = Buffer.allocUnsafe(Number(opened.size) + 1);
  let count = 0;
  while (count < bytes.length) {
    authority.requireScope(relative);
    const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
    authority.checkScope();
    if (!bytesRead) break;
    count += bytesRead;
  }
  return { bytes, count };
}

async function openAuthenticatedRoot(
  authority: DescriptorReadAuthority,
  descriptors: ReadDescriptors,
): Promise<FileHandle> {
  try {
    const root = (descriptors.root = await open(authority.root, directoryFlags));
    authority.checkScope();
    const info = await root.stat();
    authority.checkScope();
    if (!info.isDirectory() || info.dev !== authority.device || info.ino !== authority.inode)
      throw new StandaloneError('VAULT_IDENTITY_CHANGED');
    await authority.rootCheck();
    authority.checkScope();
    return root;
  } catch {
    authority.checkScope();
    throw new StandaloneError('VAULT_IDENTITY_CHANGED');
  }
}

/** Both walks are anchored in the same authenticated root descriptor. */
async function walkParents(
  authority: DescriptorReadAuthority,
  root: FileHandle,
  parts: string[],
  descriptors: ReadDescriptors,
  phase: 'parent' | 'recheckedParent',
): Promise<FileHandle> {
  for (const part of parts.slice(0, -1)) {
    authority.checkScope();
    const previous = descriptors[phase];
    const parent = previous ?? root;
    // Record ownership before checking revocation or closing the prior parent.
    descriptors[phase] = await open('/proc/self/fd/' + parent.fd + '/' + part, directoryFlags);
    await previous?.close();
    authority.checkScope();
  }
  return descriptors[phase] ?? root;
}

async function verifyDescriptor(
  authority: DescriptorReadAuthority,
  handle: FileHandle,
  finalParent: FileHandle,
  parts: string[],
  opened: BigIntStats,
  count: number,
): Promise<void> {
  const pathAfter = await lstat(
    '/proc/self/fd/' + finalParent.fd + '/' + parts[parts.length - 1]!,
    { bigint: true },
  );
  authority.checkScope();
  await authority.rootCheck();
  authority.checkScope();
  const after = await handle.stat({ bigint: true });
  authority.checkScope();
  // Procfs reports the actual descriptor path, not the caller's alias.
  if (
    after.size !== BigInt(count) ||
    !sameVersion(opened, after) ||
    !sameVersion(opened, pathAfter) ||
    (await readlink('/proc/self/fd/' + handle.fd)) !== join(authority.root, ...parts)
  )
    throw new StandaloneError('SOURCE_CHANGED');
  authority.checkScope();
}

async function closeDescriptors(descriptors: ReadDescriptors): Promise<void> {
  // Cleanup remains unconditional, including after scope revocation or a
  // sibling close failure. The enclosing physical slot stays held.
  try {
    await descriptors.file?.close();
  } finally {
    try {
      await descriptors.recheckedParent?.close();
    } finally {
      try {
        await descriptors.parent?.close();
      } finally {
        await descriptors.root?.close();
      }
    }
  }
}

async function readDescriptorTransaction(
  authority: DescriptorReadAuthority,
  relative: string,
): Promise<DescriptorObservation> {
  const parts = relative.split('/');
  const descriptors: ReadDescriptors = {};
  try {
    const root = await openAuthenticatedRoot(authority, descriptors);
    authority.checkScope();
    const parent = await walkParents(authority, root, parts, descriptors, 'parent');
    authority.requireScope(relative);
    const handle = (descriptors.file = await open(
      '/proc/self/fd/' + parent.fd + '/' + parts[parts.length - 1]!,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ));
    authority.checkScope();
    const opened = await handle.stat({ bigint: true });
    authority.checkScope();
    const maximum = requireOriginalSize(relative, opened, authority.attachments);
    const { bytes, count } = await readBoundedBytes(authority, handle, relative, opened);
    authority.requireScope(relative);
    if (count > maximum) throw new StandaloneError('SOURCE_LIMIT');
    // The opened parent may have been moved. Rewalk from the original root
    // without following substituted symlinks before accepting the bytes.
    const finalParent = await walkParents(authority, root, parts, descriptors, 'recheckedParent');
    authority.checkScope();
    await verifyDescriptor(authority, handle, finalParent, parts, opened, count);
    authority.checkScope();
    return {
      bytes: bytes.subarray(0, count),
      version: versionFields(opened),
      info: opened,
    };
  } catch (cause) {
    authority.checkScope();
    if (cause instanceof StandaloneError) throw cause;
    // Traversal errors never fall back to pathname reading.
    await authority.rootCheck();
    throw new StandaloneError('SOURCE_REJECTED');
  } finally {
    await closeDescriptors(descriptors);
  }
}
export { privateIndexPath } from './private-index-path';
