/** Resource-bounded mixed-generation persistence.
 *
 * Markdown keeps the accepted monolithic generation.  Attachment evidence is
 * stored as immutable JSONL, one source per shard. Term postings, literal-trigram
 * postings and evidence offsets/digests are separate bounded sidecars so each
 * query reads only the structures it needs. The active manifest contains only
 * Markdown documents and attachment descriptors. Selected evidence records are
 * random-read from JSONL; no corpus-sized attachment object is parsed.
 */
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { canonical } from '../advanced/protocol';
import { literalScore, matchedTermScore } from './lexical-scoring';
import { BOUNDS, MIXED_SCHEMA, StandaloneError, hash, isDigest, isRecord } from './contracts';
import {
  validateAttachmentDocument,
  type AttachmentSourceVersion,
  type NativeParsedBlock,
} from './native-document';
import {
  atomicFile,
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
  validateEvidenceIndex,
  validatePostings,
  type SegmentedAttachmentSource,
  type SegmentedGeneration,
  type MixedDocument,
  type MixedInput,
  type EvidenceIndex,
  type PostingsShard,
} from './segmented-format';
import { gramSet, bloomHas, segmentedBytes, descriptor } from './segmented-shards';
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
export type SegmentedCandidate = {
  doc: SegmentedAttachmentSource;
  block: NativeParsedBlock;
  score: number;
};
export type SegmentedQuery = {
  literal: boolean;
  needle: string;
  tokens: string[];
  mandatoryIds: string[];
  limit: number;
};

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
function intersect(lists: number[][]): number[] {
  if (!lists.length) return [];
  let result = [...lists[0]!];
  for (const list of lists.slice(1)) {
    const set = new Set(list);
    result = result.filter((n) => set.has(n));
    if (!result.length) break;
  }
  return result;
}
function insertTop<T extends { score: number; doc: SegmentedAttachmentSource; order: number }>(
  items: T[],
  value: T,
  limit: number,
): void {
  items.push(value);
  items.sort(
    (a, b) => b.score - a.score || order(a.doc.sourceId, b.doc.sourceId) || a.order - b.order,
  );
  if (items.length > limit) items.length = limit;
}

export class SegmentedGenerationStore {
  private current: Pointer | null = null;
  private previous: Pointer | null = null;
  private uncertain = false;
  private constructor(
    readonly dir: string,
    readonly rootId: string,
    private diskBytes: number,
  ) {}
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
  private async fallback(current: Pointer): Promise<Pointer | null> {
    for (const name of ['INFLIGHT_PREVIOUS', 'PREVIOUS'] as const)
      try {
        const pointer = await this.pointer(name);
        if (pointer && !samePointer(pointer, current)) {
          await this.generation(pointer);
          return pointer;
        }
      } catch (error) {
        if (error instanceof StandaloneError && error.code === 'VAULT_IDENTITY_CHANGED')
          throw error;
      }
    return null;
  }
  async load(): Promise<SegmentedLoadResult> {
    let error: string | null = null;
    for (const name of ['CURRENT', 'INFLIGHT_PREVIOUS', 'PREVIOUS'] as const)
      try {
        const p = await this.pointer(name);
        if (!p) continue;
        const generation = await this.generation(p);
        this.current = p;
        this.previous = await this.fallback(p);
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
    if (this.current) {
      await this.generation(this.current);
      let inFlight: Pointer | null;
      try {
        inFlight = await this.pointer('INFLIGHT_PREVIOUS');
      } catch (error) {
        if (!(
          error instanceof StandaloneError &&
          (error.code === 'INDEX_CORRUPT' || error.code === 'INDEX_INCOMPATIBLE')
        ))
          throw error;
        inFlight = null;
      }
      if (inFlight && !samePointer(inFlight, this.current))
        try {
          await this.generation(inFlight);
        } catch (error) {
          if (!(
            error instanceof StandaloneError &&
            (error.code === 'INDEX_CORRUPT' || error.code === 'INDEX_INCOMPATIBLE')
          ))
            throw error;
          inFlight = null;
        }
      if (inFlight && !samePointer(inFlight, this.current)) {
        let saved: Pointer | null;
        try {
          saved = await this.pointer('PREVIOUS');
        } catch {
          saved = null;
        }
        if (!samePointer(saved, inFlight))
          await this.replaceFile('PREVIOUS', Buffer.from(JSON.stringify(inFlight)));
      }
      if (!(await this.pointer('PREVIOUS')))
        await this.replaceFile('PREVIOUS', Buffer.from(JSON.stringify(this.current)));
      await this.replaceFile('INFLIGHT_PREVIOUS', Buffer.from(JSON.stringify(this.current)));
    }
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
      if (!renamed)
        try {
          const observed = await this.pointer('CURRENT');
          if (samePointer(observed, pointer)) {
            const verified = await this.generation(pointer),
              rollback = await this.pointer('INFLIGHT_PREVIOUS');
            if (!samePointer(rollback, this.current))
              throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
            if (rollback) await this.generation(rollback);
            promote(verified);
            publication = 'rename-authenticated-after-error';
            warning = 'INDEX_DURABILITY_UNCERTAIN';
          } else if (samePointer(observed, this.current)) {
            if (observed) await this.generation(observed);
            throw error;
          } else throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
        } catch (observationError) {
          if (observationError === error) throw error;
          this.uncertain = true;
          throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
        }
      else warning = 'INDEX_DURABILITY_UNCERTAIN';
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
  private async evidenceIndex(doc: SegmentedAttachmentSource): Promise<EvidenceIndex> {
    const raw = await readBounded(join(this.dir, doc.evidenceIndexFile), doc.evidenceIndexBytes);
    if (!raw || raw.length !== doc.evidenceIndexBytes || hash(raw) !== doc.evidenceIndexSha256)
      throw new StandaloneError('INDEX_CORRUPT');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new StandaloneError('INDEX_CORRUPT');
    }
    return validateEvidenceIndex(parsed, doc);
  }
  private async postings(doc: SegmentedAttachmentSource, literal: boolean): Promise<PostingsShard> {
    const file = literal ? doc.gramFile : doc.termFile,
      bytes = literal ? doc.gramBytes : doc.termBytes,
      digest = literal ? doc.gramSha256 : doc.termSha256;
    const raw = await readBounded(join(this.dir, file), bytes);
    if (!raw || raw.length !== bytes || hash(raw) !== digest)
      throw new StandaloneError('INDEX_CORRUPT');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new StandaloneError('INDEX_CORRUPT');
    }
    return validatePostings(parsed, doc, literal);
  }
  async readBlock(doc: SegmentedAttachmentSource, order: number): Promise<NativeParsedBlock> {
    if (!Number.isSafeInteger(order) || order < 0 || order >= doc.blockCount)
      throw new StandaloneError('INDEX_CORRUPT');
    return this.block(doc, await this.evidenceIndex(doc), order);
  }
  async block(
    doc: SegmentedAttachmentSource,
    index: EvidenceIndex,
    order: number,
  ): Promise<NativeParsedBlock> {
    const start = index.offsets[order]!,
      end = index.offsets[order + 1]!;
    const fd = await open(
      join(this.dir, doc.evidenceFile),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const b = Buffer.alloc(end - start);
      const r = await fd.read(b, 0, b.length, start);
      if (r.bytesRead !== b.length) throw new StandaloneError('INDEX_CORRUPT');
      const line = b.toString('utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.endsWith('\n') ? line.slice(0, -1) : line);
      } catch {
        throw new StandaloneError('INDEX_CORRUPT');
      }
      if (
        !isRecord(parsed) ||
        parsed.order !== order ||
        parsed.sourceId !== doc.sourceId ||
        parsed.sourceSha256 !== doc.sha256 ||
        hash(canonical(parsed)) !== index.records[order]
      )
        throw new StandaloneError('INDEX_CORRUPT');
      return parsed as NativeParsedBlock;
    } finally {
      await fd.close();
    }
  }
  async candidates(
    documents: SegmentedAttachmentSource[],
    query: SegmentedQuery,
  ): Promise<SegmentedCandidate[]> {
    const refs: {
      doc: SegmentedAttachmentSource;
      order: number;
      score: number;
    }[] = [];
    const literalGrams = query.literal ? [...gramSet(query.needle)] : [];
    for (const doc of documents.sort((a, b) => order(a.sourceId, b.sourceId))) {
      if (!['ok', 'partial'].includes(doc.extractionStatus)) continue;
      if (query.literal && literalGrams.some((g) => !bloomHas(doc.gramBloom, g))) continue;
      if (
        !query.literal &&
        (query.mandatoryIds.some((t) => !bloomHas(doc.termBloom, t)) ||
          (query.tokens.length > 0 && !query.tokens.some((t) => bloomHas(doc.termBloom, t))))
      )
        continue;
      const shard = await this.postings(doc, query.literal),
        postingMap = new Map(shard.postings);
      let orders: number[] = [];
      if (query.literal) {
        const lists = literalGrams.map((g) => postingMap.get(g) ?? []);
        orders = intersect(lists);
        if (!orders.length) continue;
        const index = await this.evidenceIndex(doc);
        for (const n of orders) {
          const block = await this.block(doc, index, n);
          const score = literalScore(block, query.needle);
          if (score !== null) insertTop(refs, { doc, order: n, score }, query.limit);
        }
        continue;
      }
      const mandatory = query.mandatoryIds.map((t) => postingMap.get(t) ?? []);
      if (mandatory.some((x) => !x.length)) continue;
      const union = new Set<number>();
      for (const t of query.tokens) for (const n of postingMap.get(t) ?? []) union.add(n);
      orders = [...union]
        .filter((n) => mandatory.every((list) => list.includes(n)))
        .sort((a, b) => a - b);
      for (const n of orders) {
        const present = query.tokens.filter((t) => (postingMap.get(t) ?? []).includes(n));
        const score = matchedTermScore(present, query.tokens.length);
        insertTop(refs, { doc, order: n, score }, query.limit);
      }
    }
    const indexes = new Map<string, EvidenceIndex>(),
      result: SegmentedCandidate[] = [];
    for (const ref of refs) {
      let index = indexes.get(ref.doc.sourceId);
      if (!index) {
        index = await this.evidenceIndex(ref.doc);
        indexes.set(ref.doc.sourceId, index);
      }
      result.push({
        doc: ref.doc,
        block: await this.block(ref.doc, index, ref.order),
        score: ref.score,
      });
    }
    return result;
  }
}
