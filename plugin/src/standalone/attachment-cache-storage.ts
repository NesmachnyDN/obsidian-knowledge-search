/** Private, bounded per-source persistence for the source-only extraction cache.
 * The manifest is metadata only; extraction evidence remains in authenticated
 * per-source files and never becomes a second retrieval authority. */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstat, opendir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical } from '../advanced/protocol';
import { EXTRACTION_MAX_RESPONSE } from '../advanced/extraction-protocol';
import { parseCanonical, persist, strictFile, syncDirectory } from '../advanced/storage';
import { BOUNDS, isDigest, isRecord, StandaloneError } from './contracts';

const STORAGE_SCHEMA = 'oks-p1-attachment-cache-storage-v2' as const;
const MANIFEST = 'manifest';
const KEY = 'key';
const LOCK = 'write-lock';
const entryPattern = /^entry-([a-f0-9]{64})-([a-f0-9]{64})$/;
const stagePattern = /^\.stage-[a-f0-9-]{36}$/;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_ENTRY_BYTES = EXTRACTION_MAX_RESPONSE + 2 * 1024 * 1024;
// Measured P1.5 real-corpus cache is ~1.6 GiB; 4 GiB keeps >2x headroom
// while bounding the combined extraction+segmented derivative footprint.
const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_ENTRIES = BOUNDS.practicalSources;
export const ATTACHMENT_CACHE_LIMITS = Object.freeze({
  maxManifestBytes: MAX_MANIFEST_BYTES,
  maxEntryBytes: MAX_ENTRY_BYTES,
  maxTotalBytes: MAX_TOTAL_BYTES,
  maxEntries: MAX_ENTRIES,
});
type ManifestEntry = Readonly<{ key: string; file: string; bytes: number }>;
type ManifestBody = Readonly<{
  schema: typeof STORAGE_SCHEMA;
  rootId: string;
  totalBytes: number;
  entries: ManifestEntry[];
}>;

const corrupt = (): never => {
  throw new StandaloneError('INDEX_CORRUPT');
};
const incompatible = (): never => {
  throw new StandaloneError('INDEX_INCOMPATIBLE');
};
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const auth = (key: Buffer, body: unknown): string =>
  createHmac('sha256', key).update(canonical(body)).digest('hex');
const safeEqual = (a: string, b: string): boolean =>
  isDigest(a) && isDigest(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const pathKey = (key: Buffer, sourceId: string): string =>
  createHmac('sha256', key).update('source\0').update(sourceId).digest('hex');
const payloadHash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const privateFile = async (path: string, bytes: number, uid: number): Promise<boolean> => {
  try {
    const s = await lstat(path);
    return (
      s.isFile() &&
      !s.isSymbolicLink() &&
      s.nlink === 1 &&
      s.uid === uid &&
      (s.mode & 0o077) === 0 &&
      s.size === bytes
    );
  } catch {
    return false;
  }
};

export class AttachmentCacheStorage {
  private initialized = false;
  private key?: Buffer;
  constructor(private readonly rootId: string) {}

  private async read(path: string, max: number): Promise<Buffer | null> {
    const uid = process.getuid?.();
    if (uid === undefined) corrupt();
    try {
      return await strictFile(path, max, uid);
    } catch (e) {
      if (absent(e)) return null;
      return corrupt();
    }
  }
  private validateManifest(v: unknown): ManifestBody {
    if (
      !exact(v, ['body', 'mac']) ||
      !isDigest(v.mac) ||
      !exact(v.body, ['schema', 'rootId', 'totalBytes', 'entries'])
    )
      return corrupt();
    const body = v.body;
    if (
      body.schema !== STORAGE_SCHEMA ||
      body.rootId !== this.rootId ||
      !Number.isSafeInteger(body.totalBytes) ||
      Number(body.totalBytes) < 0 ||
      Number(body.totalBytes) > MAX_TOTAL_BYTES ||
      !Array.isArray(body.entries) ||
      body.entries.length > MAX_ENTRIES
    )
      return corrupt();
    const keys = new Set<string>(),
      files = new Set<string>();
    let total = 0;
    for (const raw of body.entries) {
      if (
        !exact(raw, ['key', 'file', 'bytes']) ||
        !isDigest(raw.key) ||
        typeof raw.file !== 'string' ||
        !Number.isSafeInteger(raw.bytes) ||
        Number(raw.bytes) < 1 ||
        Number(raw.bytes) > MAX_ENTRY_BYTES ||
        keys.has(raw.key) ||
        files.has(raw.file)
      )
        return corrupt();
      const m = entryPattern.exec(raw.file);
      if (!m || m[1] !== raw.key) return corrupt();
      keys.add(raw.key);
      files.add(raw.file);
      total += Number(raw.bytes);
      if (total > MAX_TOTAL_BYTES) return corrupt();
    }
    if (total !== body.totalBytes) return corrupt();
    const secret = this.key;
    if (!secret || !safeEqual(v.mac, auth(secret, body))) return corrupt();
    return body as ManifestBody;
  }
  private async manifest(dir: string): Promise<ManifestBody> {
    const bytes = await this.read(join(dir, MANIFEST), MAX_MANIFEST_BYTES);
    return bytes
      ? this.validateManifest(parseCanonical(bytes))
      : { schema: STORAGE_SCHEMA, rootId: this.rootId, totalBytes: 0, entries: [] };
  }
  private envelope<T>(body: T): Buffer {
    const key = this.key;
    if (!key) throw new StandaloneError('INDEX_CORRUPT');
    return Buffer.from(canonical({ body, mac: auth(key, body) }), 'utf8');
  }
  /** One directory scan/stat reconciliation per cache instance. Must run under the write lock. */
  async initialize(dir: string): Promise<void> {
    if (this.initialized) return;
    const uid = process.getuid?.();
    if (uid === undefined) throw new StandaloneError('INDEX_CORRUPT');
    const owner = uid;
    const names: string[] = [];
    const entries = await opendir(dir);
    try {
      while (true) {
        const e = await entries.read();
        if (!e) break;
        names.push(e.name);
      }
    } finally {
      await entries.close();
    }
    if (names.includes('snapshot')) incompatible();
    for (const name of names) {
      if (
        name === KEY ||
        name === MANIFEST ||
        name === LOCK ||
        entryPattern.test(name) ||
        stagePattern.test(name)
      )
        continue;
      corrupt();
    }
    let key = await this.read(join(dir, KEY), 32);
    const persisted = names.some((n) => n === MANIFEST || entryPattern.test(n));
    if (!key) {
      if (persisted) corrupt();
      key = randomBytes(32);
      await persist(join(dir, KEY), key);
      await syncDirectory(dir);
    }
    if (key.length !== 32) corrupt();
    this.key = key;
    let changed = false;
    for (const name of names.filter((n) => stagePattern.test(n))) {
      await unlink(join(dir, name)).catch((e) => {
        if (!absent(e)) corrupt();
      });
      changed = true;
    }
    const manifest = await this.manifest(dir);
    const referenced = new Set(manifest.entries.map((e) => e.file));
    const actualEntries = names.filter((n) => entryPattern.test(n));
    for (const item of manifest.entries) {
      if (
        !actualEntries.includes(item.file) ||
        !(await privateFile(join(dir, item.file), item.bytes, owner))
      )
        corrupt();
    }
    for (const file of actualEntries)
      if (!referenced.has(file)) {
        await unlink(join(dir, file)).catch((e) => {
          if (!absent(e)) corrupt();
        });
        changed = true;
      }
    if (changed) await syncDirectory(dir);
    this.initialized = true;
  }
  private async entry(dir: string, item: ManifestEntry): Promise<unknown> {
    const bytes = await this.read(join(dir, item.file), MAX_ENTRY_BYTES);
    if (!bytes || bytes.length !== item.bytes) return corrupt();
    const m = entryPattern.exec(item.file);
    if (!m || payloadHash(bytes) !== m[2]) return corrupt();
    const v = parseCanonical(bytes);
    if (
      !exact(v, ['body', 'mac']) ||
      !isDigest(v.mac) ||
      !exact(v.body, ['schema', 'rootId', 'entry']) ||
      v.body.schema !== STORAGE_SCHEMA ||
      v.body.rootId !== this.rootId
    )
      return corrupt();
    const secret = this.key;
    if (!secret || !safeEqual(v.mac, auth(secret, v.body))) return corrupt();
    return v.body.entry;
  }
  private async liveKey(dir: string): Promise<Buffer> {
    const expected = this.key;
    if (!this.initialized || !expected) throw new StandaloneError('INDEX_CORRUPT');
    const current = await this.read(join(dir, KEY), 32);
    if (!current || current.length !== expected.length || !timingSafeEqual(current, expected))
      return corrupt();
    return current;
  }
  async load(dir: string, sourceId: string): Promise<unknown | null> {
    const secret = await this.liveKey(dir);
    const manifest = await this.manifest(dir),
      key = pathKey(secret, sourceId);
    const item = manifest.entries.find((e) => e.key === key);
    return item ? this.entry(dir, item) : null;
  }
  async save(
    dir: string,
    sourceId: string,
    entry: unknown,
    beforePublish: () => Promise<void>,
  ): Promise<void> {
    const secret = await this.liveKey(dir);
    const manifest = await this.manifest(dir),
      key = pathKey(secret, sourceId);
    const body = { schema: STORAGE_SCHEMA, rootId: this.rootId, entry } as const;
    const payload = this.envelope(body);
    if (payload.length > MAX_ENTRY_BYTES) throw new StandaloneError('INDEX_LIMIT');
    const filename = 'entry-' + key + '-' + payloadHash(payload);
    const previous = manifest.entries.find((e) => e.key === key);
    const rest = manifest.entries.filter((e) => e.key !== key);
    if (!previous && rest.length >= MAX_ENTRIES) throw new StandaloneError('INDEX_LIMIT');
    const total = manifest.totalBytes - (previous?.bytes ?? 0) + payload.length;
    if (total > MAX_TOTAL_BYTES) throw new StandaloneError('INDEX_LIMIT');
    const next: ManifestBody = {
      schema: STORAGE_SCHEMA,
      rootId: this.rootId,
      totalBytes: total,
      entries: [...rest, { key, file: filename, bytes: payload.length }].sort((a, b) =>
        a.key.localeCompare(b.key),
      ),
    };
    const manifestPayload = this.envelope(next);
    if (manifestPayload.length > MAX_MANIFEST_BYTES) throw new StandaloneError('INDEX_LIMIT');
    const entryStage = join(dir, '.stage-' + randomUUID()),
      manifestStage = join(dir, '.stage-' + randomUUID());
    let entryPublished = false,
      manifestPublished = false;
    try {
      await persist(entryStage, payload);
      await beforePublish();
      await rename(entryStage, join(dir, filename));
      entryPublished = true;
      await syncDirectory(dir);
      await persist(manifestStage, manifestPayload);
      await beforePublish();
      await rename(manifestStage, join(dir, MANIFEST));
      manifestPublished = true;
      await syncDirectory(dir);
      if (previous && previous.file !== filename) {
        await unlink(join(dir, previous.file)).catch((e) => {
          if (!absent(e)) throw e;
        });
        await syncDirectory(dir);
      }
    } finally {
      await unlink(entryStage).catch((e) => {
        if (!absent(e)) throw e;
      });
      await unlink(manifestStage).catch((e) => {
        if (!absent(e)) throw e;
      });
      if (entryPublished && !manifestPublished)
        await unlink(join(dir, filename)).catch((e) => {
          if (!absent(e)) throw e;
        });
    }
  }
}
