/** Host-private source-only cache. No second index or implicit route admission. */
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { canonical, canonicalFrame } from '../advanced/protocol';
import {
  parseExtractionFrame,
  EXTRACTION_MAX_RESPONSE,
  EXTRACTION_VERSION,
  type ExtractionConfig,
  type ExtractionProfile,
  type ExtractionReply,
  type ExtractionRequest,
  type RuntimeIdentity,
} from '../advanced/extraction-protocol';
import { verifyProvenance } from '../advanced/provenance';
import { readAttachmentSource, type TrustedVaultRoot } from '../advanced/source';
import { RuntimeAdmissionError } from '../advanced/runtime-admission';
import { AdvancedIngestRunner } from '../advanced/runner';
import { withPrivateDerivedDirectory } from '../advanced/private-directory';
import { PrivateKernelLock } from '../advanced/private-kernel-lock';
import { privateIndexPath } from './source';
import {
  sourceOnlyRoute,
  isExtractionProfile,
  profileMatchesFormat,
  type AttachmentRoute,
} from './document-formats';
import { hash, isDigest, isRecord, StandaloneError, validVaultRelativePath } from './contracts';
import { AttachmentCacheStorage } from './attachment-cache-storage';
export type { AttachmentRoute } from './document-formats';

const IDENTITY_SCHEMA = 'oks-p1-attachment-cache-v1' as const;
export type AttachmentAuthority = Readonly<{ current(): boolean; allows(path: string): boolean }>;
export type AttachmentIdentity = Readonly<{
  schema: typeof IDENTITY_SCHEMA;
  profileId: ExtractionProfile;
  optionsDigest: string;
  buildId: string;
  runtimeId: string;
}>;
export type ExtractionRetry = Readonly<{
  kind: 'deterministic-failure';
  attempts: number;
  retryAfterUnixMs: number;
  error: string;
}>;
export type CachedExtraction = Readonly<{
  sourceId: string;
  sha256: string;
  identity: AttachmentIdentity;
  reply: ExtractionReply;
  retry?: ExtractionRetry;
}>;
export type AttachmentExtractor = Readonly<{
  extract(
    input: Readonly<{ sourceId: string; sha256: string; profileId: ExtractionProfile }>,
  ): Promise<ExtractionReply>;
}>;
/** Host admission can refuse before any worker reply exists. Only proven pressure
 * becomes a source-less retryable result; other exceptions keep their failure semantics. */
function pressureFailure(error: unknown): ExtractionReply {
  if (!(error instanceof RuntimeAdmissionError) || error.reason !== 'pressure') throw error;
  return {
    protocolVersion: EXTRACTION_VERSION,
    requestId: randomBytes(24).toString('hex'),
    operation: 'extract',
    status: 'failed',
    source: null,
    error: error.code,
  };
}
const corrupt = (): never => {
  throw new StandaloneError('INDEX_CORRUPT');
};
export function attachmentRoute(path: string): AttachmentRoute | null {
  return validVaultRelativePath(path) ? sourceOnlyRoute(path) : null;
}
function matchesSourceProfile(path: string, profile: ExtractionProfile): boolean {
  return validVaultRelativePath(path) && profileMatchesFormat(path, profile);
}
export function runnerAttachmentExtractor(
  runner: AdvancedIngestRunner,
  config: ExtractionConfig,
  root: TrustedVaultRoot,
  deadlineMs?: number,
  identity?: RuntimeIdentity,
): AttachmentExtractor {
  return Object.freeze({
    extract: (input) =>
      runner.extract(
        config,
        root,
        input.sourceId,
        input.sha256,
        input.profileId,
        deadlineMs,
        identity,
      ),
  });
}
function current(authority: AttachmentAuthority, path: string): void {
  if (
    authority.current() !== true ||
    authority.allows(path) !== true ||
    authority.current() !== true
  )
    throw new StandaloneError('SOURCE_CHANGED');
}
function validIdentity(value: unknown): value is AttachmentIdentity {
  return (
    isRecord(value) &&
    Object.keys(value).length === 5 &&
    value.schema === IDENTITY_SCHEMA &&
    isExtractionProfile(value.profileId) &&
    [value.optionsDigest, value.buildId, value.runtimeId].every(isDigest)
  );
}
function cached(value: unknown, path: string): CachedExtraction {
  if (
    !isRecord(value) ||
    ![4, 5].includes(Object.keys(value).length) ||
    value.sourceId !== path ||
    !isDigest(value.sha256) ||
    !validIdentity(value.identity) ||
    !matchesSourceProfile(path, value.identity.profileId) ||
    !isRecord(value.reply) ||
    !['ok', 'partial', 'empty', 'failed', 'unsupported'].includes(String(value.reply.status))
  )
    return corrupt();
  const failed = value.reply.status === 'failed' || value.reply.status === 'unsupported';
  if (failed !== Object.hasOwn(value, 'retry')) return corrupt();
  if (
    failed &&
    (!isRecord(value.retry) ||
      Object.keys(value.retry).length !== 4 ||
      value.retry.kind !== 'deterministic-failure' ||
      !Number.isSafeInteger(value.retry.attempts) ||
      Number(value.retry.attempts) < 1 ||
      Number(value.retry.attempts) > 32 ||
      !Number.isSafeInteger(value.retry.retryAfterUnixMs) ||
      Number(value.retry.retryAfterUnixMs) < 0 ||
      typeof value.retry.error !== 'string' ||
      value.retry.error !== value.reply.error)
  )
    return corrupt();
  return value as CachedExtraction;
}
function sameExtraction(
  hit: CachedExtraction | null,
  sha256: string,
  identity: AttachmentIdentity,
): hit is CachedExtraction {
  return hit !== null && hit.sha256 === sha256 && canonical(hit.identity) === canonical(identity);
}
function strictReply(
  root: TrustedVaultRoot,
  entry: CachedExtraction,
  bytes: Uint8Array,
): ExtractionReply {
  const req: ExtractionRequest = {
    protocolVersion: 5,
    requestId: entry.reply.requestId,
    operation: 'extract',
    rootPath: root.path,
    scopeId: root.id,
    sourcePath: entry.sourceId,
    expectedSha256: entry.sha256,
    profileId: entry.identity.profileId,
    deadlineUnixMs: 1,
  };
  const reply = parseExtractionFrame(canonicalFrame(entry.reply, EXTRACTION_MAX_RESPONSE), req);
  verifyProvenance({ ...reply, chunks: [] }, bytes);
  return reply;
}

/** Authenticated per-source cache with a small manifest. Existing v1 monolithic
 * snapshots are deliberately diagnosed as incompatible derived state and must
 * be rebuilt once; extraction identity itself remains compatible. */
export class AttachmentExtractionCache {
  private busy = false;
  readonly dir: string;
  private readonly storage: AttachmentCacheStorage;
  constructor(
    private readonly root: TrustedVaultRoot,
    pluginId: string,
    private readonly now: () => number = Date.now,
  ) {
    this.root = Object.freeze({ ...root });
    this.dir = join(
      dirname(privateIndexPath(root.path, root.id, pluginId)),
      'attachment-extraction',
    );
    this.storage = new AttachmentCacheStorage(root.id);
  }
  async resolveCurrent(
    path: string,
    identity: AttachmentIdentity,
    authority: AttachmentAuthority,
    extractor: AttachmentExtractor,
    cacheOnly = false,
  ): Promise<Readonly<{ route: 'cache' | 'extract'; value: CachedExtraction }>> {
    if (!validIdentity(identity) || !matchesSourceProfile(path, identity.profileId))
      throw new StandaloneError('INVALID_REQUEST');
    const exact = Object.freeze({ ...identity });
    if (this.busy) throw new StandaloneError('INDEX_LIMIT');
    this.busy = true;
    try {
      current(authority, path);
      const original = await readAttachmentSource(this.root, path);
      current(authority, path);
      const result = await withPrivateDerivedDirectory(
        this.dir,
        this.root.path,
        async (dir) => {
          current(authority, path);
          const lock = await PrivateKernelLock.acquire(dir, 'write-lock');
          try {
            await this.storage.initialize(dir);
            current(authority, path);
            const raw = await this.storage.load(dir, path);
            current(authority, path);
            const hit = raw === null ? null : cached(raw, path);
            const fresh = async () => {
              current(authority, path);
              const actual = await readAttachmentSource(this.root, path);
              current(authority, path);
              if (actual.sha256 !== original.sha256) throw new StandaloneError('SOURCE_CHANGED');
            };
            if (
              sameExtraction(hit, original.sha256, exact) &&
              (!hit.retry ||
                hit.reply.status === 'unsupported' ||
                this.now() < hit.retry.retryAfterUnixMs)
            ) {
              const reply = strictReply(this.root, hit, original.bytes);
              await fresh();
              return { route: 'cache' as const, value: { ...hit, reply } };
            }
            if (cacheOnly) throw new StandaloneError('INDEX_UNAVAILABLE');
            await fresh();
            const reply = await extractor
              .extract({ sourceId: path, sha256: original.sha256, profileId: exact.profileId })
              .catch(pressureFailure);
            current(authority, path);
            const priorAttempts = sameExtraction(hit, original.sha256, exact)
              ? (hit.retry?.attempts ?? 0)
              : 0;
            const retry =
              reply.status === 'failed' || reply.status === 'unsupported'
                ? {
                    kind: 'deterministic-failure' as const,
                    attempts: Math.min(32, priorAttempts + 1),
                    retryAfterUnixMs:
                      reply.status === 'unsupported'
                        ? Number.MAX_SAFE_INTEGER
                        : this.now() +
                          Math.min(
                            24 * 60 * 60 * 1000,
                            60 * 60 * 1000 * 2 ** Math.min(4, priorAttempts),
                          ),
                    error: reply.error!,
                  }
                : undefined;
            const candidate: CachedExtraction = {
              sourceId: path,
              sha256: original.sha256,
              identity: exact,
              reply,
              ...(retry ? { retry } : {}),
            };
            const value: CachedExtraction = {
              ...candidate,
              reply: strictReply(this.root, candidate, original.bytes),
            };
            await fresh();
            await this.storage.save(dir, path, value, async () => {
              await fresh();
              current(authority, path);
            });
            await fresh();
            return { route: 'extract' as const, value };
          } finally {
            await lock.close();
          }
        },
        true,
      );
      current(authority, path);
      const final = await readAttachmentSource(this.root, path);
      current(authority, path);
      if (final.sha256 !== original.sha256) throw new StandaloneError('SOURCE_CHANGED');
      return result;
    } finally {
      this.busy = false;
    }
  }
  /** Authenticate the exact cache entry against bytes already read by the
   * canonical search owner.  The caller performs the final current-original
   * read immediately before publication; do not re-read or re-project the
   * complete extraction here. */
  async verifyObserved(
    path: string,
    identity: AttachmentIdentity,
    bytes: Uint8Array,
    authority: AttachmentAuthority,
  ): Promise<CachedExtraction> {
    if (!validIdentity(identity) || !matchesSourceProfile(path, identity.profileId))
      throw new StandaloneError('INVALID_REQUEST');
    current(authority, path);
    const sha256 = hash(bytes);
    const result = await withPrivateDerivedDirectory(
      this.dir,
      this.root.path,
      async (dir) => {
        await this.storage.initialize(dir);
        current(authority, path);
        const raw = await this.storage.load(dir, path);
        current(authority, path);
        if (raw === null) throw new StandaloneError('INDEX_UNAVAILABLE');
        const hit = cached(raw, path);
        if (!sameExtraction(hit, sha256, identity)) throw new StandaloneError('SOURCE_CHANGED');
        return { ...hit, reply: strictReply(this.root, hit, bytes) };
      },
      true,
    );
    current(authority, path);
    return result;
  }
}
