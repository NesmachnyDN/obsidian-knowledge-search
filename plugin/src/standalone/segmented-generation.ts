/** Resource-bounded mixed-generation persistence.
 *
 * Markdown keeps the accepted monolithic generation.  Attachment evidence is
 * stored as immutable JSONL, one source per shard. Term postings, literal-trigram
 * postings and evidence offsets/digests are separate bounded sidecars so each
 * query reads only the structures it needs. The active manifest contains only
 * Markdown documents and attachment descriptors. Selected evidence records are
 * random-read from JSONL; no corpus-sized attachment object is parsed.
 */
import { lstat, mkdir, readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { BOUNDS, MIXED_SCHEMA, StandaloneError, hash, isDigest } from './contracts';
import {
  validateAttachmentDocument,
  type AttachmentSourceVersion,
  type NativeParsedBlock,
} from './native-document';
import {
  atomicFile,
  authenticatedFallback,
  prepareRollback,
  authenticateRejectedRename,
  decodeGenerationPointer,
  readBounded,
  samePointer,
  syncDir,
  type GenerationPointer,
} from './generation-storage-primitives';

import {
  MAX_MANIFEST_BYTES,
  segmentedManifestAdmission,
  segmentedDiskAdmission,
  exact,
  order,
  attachment,
  segmentedAttachment,
  createManifest,
  validateSegmentedGeneration,
  type SegmentedAttachmentSource,
  type SegmentedGeneration,
  type MixedDocument,
  type MixedInput,
  type EvidenceIndex,
} from './segmented-format';
import { segmentedBytes, descriptor } from './segmented-shards';
export {
  SEGMENTED_RESOURCE_LIMITS,
  segmentedManifestAdmission,
  segmentedDiskAdmission,
  segmentedAttachment,
  mixedBlockCount,
  segmentedGenerationId,
  validateSegmentedGeneration,
} from './segmented-format';
export type {
  SegmentedAttachmentSource,
  SegmentedGeneration,
  MixedDocument,
  MixedInput,
} from './segmented-format';
const MAX_GENERATIONS = 4;
import {
  SegmentedShardReader,
  type SegmentedCandidate,
  type SegmentedQuery,
} from './segmented-shard-reader';
export type { SegmentedCandidate, SegmentedQuery } from './segmented-shard-reader';
type Pointer = GenerationPointer<typeof MIXED_SCHEMA>;
export type SegmentedLoadResult = {
  generation: SegmentedGeneration | null;
  recovered: boolean;
  error: string | null;
};
export type SegmentedCommitOutcome = {
  generation: SegmentedGeneration;
  publication: 'rename-confirmed' | 'rename-authenticated-after-error';
  maintenanceWarning: 'INDEX_GC_FAILED' | 'INDEX_DURABILITY_UNCERTAIN' | null;
};

const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
async function privateDir(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new StandaloneError('CACHE_PATH_INVALID');
  await mkdir(path, { recursive: true, mode: 0o700 });
  const s = await lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink() || (s.mode & 0o077) !== 0)
    throw new StandaloneError('CACHE_PATH_REJECTED');
}
export class SegmentedGenerationStore {
  private current: Pointer | null = null;
  private previous: Pointer | null = null;
  private uncertain = false;
  private readonly shardReader: SegmentedShardReader;
  private constructor(
    readonly dir: string,
    readonly rootId: string,
    private diskBytes: number,
  ) {
    this.shardReader = new SegmentedShardReader(dir);
  }
  static async open(parent: string, rootId: string): Promise<SegmentedGenerationStore> {
    if (!isDigest(rootId) || !isAbsolute(parent)) throw new StandaloneError('CACHE_PATH_INVALID');
    const dir = resolve(join(parent, 'segmented'));
    await privateDir(dir);
    for (const name of await readdir(dir))
      if (name.startsWith('.stage-')) await unlink(join(dir, name)).catch(() => {});
    let diskBytes = 0;
    for (const name of await readdir(dir)) {
      const stat = await lstat(join(dir, name));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
        throw new StandaloneError('INDEX_CORRUPT');
      if (!Number.isSafeInteger(stat.size) || stat.size < 0)
        throw new StandaloneError('INDEX_CORRUPT');
      segmentedDiskAdmission(diskBytes, stat.size);
      diskBytes += stat.size;
    }
    return new SegmentedGenerationStore(dir, rootId, diskBytes);
  }
  isPublicationUncertain(): boolean {
    return this.uncertain;
  }
  private async pointer(
    name: 'CURRENT' | 'PREVIOUS' | 'INFLIGHT_PREVIOUS',
  ): Promise<Pointer | null> {
    const raw = await readBounded(join(this.dir, name), 4096);
    if (!raw) return null;
    const v = decodeGenerationPointer(raw, this.rootId);
    if (
      !exact(v, ['schemaVersion', 'rootId', 'generationId', 'contentSha256']) ||
      v.schemaVersion !== MIXED_SCHEMA ||
      !isDigest(v.generationId) ||
      !isDigest(v.contentSha256)
    )
      throw new StandaloneError('INDEX_INCOMPATIBLE');
    return v as Pointer;
  }
  private async generation(p: Pointer): Promise<SegmentedGeneration> {
    const raw = await readBounded(
      join(this.dir, `generation-${p.generationId}.json`),
      MAX_MANIFEST_BYTES,
    );
    if (!raw || hash(raw) !== p.contentSha256) throw new StandaloneError('INDEX_CORRUPT');
    let v: unknown;
    try {
      v = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new StandaloneError('INDEX_CORRUPT');
    }
    validateSegmentedGeneration(v, this.rootId);
    if (v.generationId !== p.generationId) throw new StandaloneError('INDEX_INCOMPATIBLE');
    for (const d of v.documents)
      if (attachment(d)) {
        const files = [
          [d.evidenceFile, d.evidenceBytes],
          [d.evidenceIndexFile, d.evidenceIndexBytes],
          [d.termFile, d.termBytes],
          [d.gramFile, d.gramBytes],
        ] as const;
        const stats = await Promise.all(files.map(([name]) => lstat(join(this.dir, name))));
        if (
          stats.some(
            (stat, i) =>
              !stat.isFile() ||
              stat.isSymbolicLink() ||
              stat.nlink !== 1 ||
              stat.size !== files[i]![1],
          )
        )
          throw new StandaloneError('INDEX_CORRUPT');
      }
    return v;
  }
  async load(): Promise<SegmentedLoadResult> {
    let error: string | null = null;
    for (const name of ['CURRENT', 'INFLIGHT_PREVIOUS', 'PREVIOUS'] as const)
      try {
        const p = await this.pointer(name);
        if (!p) continue;
        const generation = await this.generation(p);
        this.current = p;
        this.previous = await authenticatedFallback(
          p,
          (name) => this.pointer(name),
          (p) => this.generation(p),
        );
        return {
          generation,
          recovered: name !== 'CURRENT',
          error: name === 'CURRENT' ? null : error,
        };
      } catch (e) {
        if (e instanceof StandaloneError && e.code === 'VAULT_IDENTITY_CHANGED') throw e;
        error = e instanceof StandaloneError ? e.code : 'INDEX_IO_ERROR';
      }
    this.current = null;
    this.previous = null;
    const existing = (await readdir(this.dir)).some(
      (name) =>
        name === 'CURRENT' ||
        name === 'PREVIOUS' ||
        name === 'INFLIGHT_PREVIOUS' ||
        /^generation-[a-f0-9]{64}\.json$/.test(name),
    );
    return {
      generation: null,
      recovered: false,
      error: error ?? (existing ? 'INDEX_CORRUPT' : null),
    };
  }
  private async replaceFile(name: string, data: Buffer): Promise<void> {
    let prior = 0;
    try {
      const stat = await lstat(join(this.dir, name));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
        throw new StandaloneError('INDEX_CORRUPT');
      prior = stat.size;
    } catch (error) {
      if (!absent(error)) throw error;
    }
    // atomicFile() writes a staged copy before rename, so admission is against the
    // complete current directory plus the transient write, not merely net growth.
    segmentedDiskAdmission(this.diskBytes, data.length);
    await atomicFile(this.dir, name, data, undefined, () => {
      this.diskBytes = this.diskBytes - prior + data.length;
    });
  }
  private async removeFile(name: string): Promise<void> {
    let stat;
    try {
      stat = await lstat(join(this.dir, name));
    } catch (error) {
      if (absent(error)) return;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
      throw new StandaloneError('INDEX_CORRUPT');
    await unlink(join(this.dir, name));
    this.diskBytes = Math.max(0, this.diskBytes - stat.size);
  }
  private async publishFile(name: string, data: Buffer): Promise<void> {
    const existing = await readBounded(join(this.dir, name), Math.max(data.length, 1));
    if (existing) {
      if (hash(existing) !== hash(data)) throw new StandaloneError('INDEX_CORRUPT');
      return;
    }
    await this.replaceFile(name, data);
  }
  /** Stage exactly one validated parser result, then let the engine release the
   * large extraction object before processing the next source. Immutable,
   * unreferenced stages are derived-only and are collected after publication. */
  async stageAttachment(doc: AttachmentSourceVersion): Promise<SegmentedAttachmentSource> {
    validateAttachmentDocument(doc, this.rootId);
    const encoded = segmentedBytes(doc);
    const d = descriptor(doc, encoded);
    await this.publishFile(d.evidenceFile, encoded.evidence);
    await this.publishFile(d.evidenceIndexFile, encoded.evidenceIndex);
    await this.publishFile(d.termFile, encoded.terms);
    await this.publishFile(d.gramFile, encoded.grams);
    return d;
  }
  async commit(
    inputs: MixedInput[],
    begin?: () => void,
    published?: (g: SegmentedGeneration) => void,
  ): Promise<SegmentedCommitOutcome> {
    if (this.uncertain) throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
    const docs: MixedDocument[] = [];
    let blocks = 0;
    for (const input of [...inputs].sort((a, b) => order(a.sourceId, b.sourceId))) {
      if (segmentedAttachment(input)) {
        docs.push(structuredClone(input));
        blocks += input.blockCount;
        continue;
      }
      if (input.sourceType === 'markdown') {
        docs.push(structuredClone(input));
        blocks += input.blocks.length;
        continue;
      }
      const d = await this.stageAttachment(input);
      blocks += d.blockCount;
      if (blocks > BOUNDS.practicalBlocks) throw new StandaloneError('INDEX_LIMIT');
      docs.push(d);
    }
    const generation = createManifest(this.rootId, docs);
    const generationId = generation.generationId;
    const generationName = `generation-${generationId}.json`;
    let body: Buffer<ArrayBufferLike> = Buffer.from(JSON.stringify(generation), 'utf8');
    segmentedManifestAdmission(body.length);
    const existing = await readBounded(join(this.dir, generationName), MAX_MANIFEST_BYTES);
    let actual = generation;
    if (existing) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(existing.toString('utf8'));
      } catch {
        throw new StandaloneError('INDEX_CORRUPT');
      }
      validateSegmentedGeneration(parsed, this.rootId);
      actual = parsed;
      body = existing;
    } else await this.publishFile(generationName, body);
    const pointer: Pointer = {
      schemaVersion: MIXED_SCHEMA,
      rootId: this.rootId,
      generationId,
      contentSha256: hash(body),
    };
    // Preserve the last completed publication across the CURRENT rename/fsync
    // window. Do not advance PREVIOUS until CURRENT is authenticated.
    if (this.current)
      await prepareRollback(
        () => this.current!,
        (name) => this.pointer(name),
        (p) => this.generation(p),
        (name, bytes) => this.replaceFile(name, bytes),
      );
    let renamed = false;
    let warning: SegmentedCommitOutcome['maintenanceWarning'] = null;
    let publication: SegmentedCommitOutcome['publication'] = 'rename-confirmed';
    const advances = !samePointer(pointer, this.current),
      prior = this.previous;
    const promote = (verified: SegmentedGeneration): void => {
      this.previous = advances ? this.current : prior;
      this.current = pointer;
      published?.(verified);
    };
    try {
      const currentBytes = Buffer.from(JSON.stringify(pointer));
      segmentedDiskAdmission(this.diskBytes, currentBytes.length);
      let priorCurrent = 0;
      try {
        priorCurrent = (await lstat(join(this.dir, 'CURRENT'))).size;
      } catch (error) {
        if (!absent(error)) throw error;
      }
      await atomicFile(this.dir, 'CURRENT', currentBytes, begin, () => {
        renamed = true;
        this.diskBytes = this.diskBytes - priorCurrent + currentBytes.length;
        promote(actual);
      });
    } catch (error) {
      if (!renamed) {
        await authenticateRejectedRename(
          error,
          pointer,
          () => this.current,
          (name) => this.pointer(name),
          (p) => this.generation(p),
          promote,
          () => {
            this.uncertain = true;
          },
        );
        publication = 'rename-authenticated-after-error';
        warning = 'INDEX_DURABILITY_UNCERTAIN';
      } else warning = 'INDEX_DURABILITY_UNCERTAIN';
    }
    // CURRENT is visible and the in-flight bridge is durable; PREVIOUS can
    // now advance. Keep the bridge when this maintenance step fails.
    if (this.previous)
      try {
        await this.replaceFile('PREVIOUS', Buffer.from(JSON.stringify(this.previous)));
      } catch {
        warning = 'INDEX_DURABILITY_UNCERTAIN';
      }
    if (!warning)
      try {
        const inFlight = await this.pointer('INFLIGHT_PREVIOUS');
        const pointers = [this.current, this.previous, inFlight].filter(
          (p): p is Pointer => p !== null,
        );
        const keep = new Set(pointers.map((p) => p.generationId)),
          referenced = new Set<string>();
        for (const p of pointers)
          for (const d of (await this.generation(p)).documents)
            if (attachment(d)) {
              referenced.add(d.evidenceFile);
              referenced.add(d.evidenceIndexFile);
              referenced.add(d.termFile);
              referenced.add(d.gramFile);
            }
        const generations = (await readdir(this.dir)).filter((n) =>
          /^generation-[a-f0-9]{64}\.json$/.test(n),
        );
        if (generations.length > MAX_GENERATIONS)
          for (const name of generations) {
            const id = name.slice(11, -5);
            if (!keep.has(id)) await this.removeFile(name);
          }
        for (const name of await readdir(this.dir))
          if (
            (name.startsWith('evidence-') ||
              name.startsWith('terms-') ||
              name.startsWith('grams-')) &&
            !referenced.has(name)
          )
            await this.removeFile(name);
        await syncDir(this.dir);
      } catch {
        warning = 'INDEX_GC_FAILED';
      }
    return { generation: actual, publication, maintenanceWarning: warning };
  }
  async readBlock(doc: SegmentedAttachmentSource, order: number): Promise<NativeParsedBlock> {
    if (!Number.isSafeInteger(order) || order < 0 || order >= doc.blockCount)
      throw new StandaloneError('INDEX_CORRUPT');
    return this.block(doc, await this.shardReader.evidenceIndex(doc), order);
  }
  block(
    doc: SegmentedAttachmentSource,
    index: EvidenceIndex,
    order: number,
  ): Promise<NativeParsedBlock> {
    return this.shardReader.block(doc, index, order);
  }
  candidates(
    documents: SegmentedAttachmentSource[],
    query: SegmentedQuery,
  ): Promise<SegmentedCandidate[]> {
    return this.shardReader.candidates(documents, query, (doc, index, order) =>
      this.block(doc, index, order),
    );
  }
}
