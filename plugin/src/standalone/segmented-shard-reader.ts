/** Read and score immutable, authenticated sidecars. Publication and source authority remain with the store and engine. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical } from '../advanced/protocol';
import { StandaloneError, hash, isRecord } from './contracts';
import { readBounded } from './generation-storage-primitives';
import { literalScore, matchedTermScore } from './lexical-scoring';
import { gramSet, bloomHas } from './segmented-shards';
import {
  order,
  validateEvidenceIndex,
  validatePostings,
  type EvidenceIndex,
  type PostingsShard,
  type SegmentedAttachmentSource,
} from './segmented-format';
import type { NativeParsedBlock } from './native-document';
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

type CandidateRef = { doc: SegmentedAttachmentSource; order: number; score: number };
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

function mayMatch(
  doc: SegmentedAttachmentSource,
  query: SegmentedQuery,
  literalGrams: string[],
): boolean {
  if (!['ok', 'partial'].includes(doc.extractionStatus)) return false;
  if (query.literal && literalGrams.some((g) => !bloomHas(doc.gramBloom, g))) return false;
  if (
    !query.literal &&
    (query.mandatoryIds.some((t) => !bloomHas(doc.termBloom, t)) ||
      (query.tokens.length > 0 && !query.tokens.some((t) => bloomHas(doc.termBloom, t))))
  )
    return false;
  return true;
}

function addTermReferences(
  refs: CandidateRef[],
  doc: SegmentedAttachmentSource,
  query: SegmentedQuery,
  postingMap: Map<string, number[]>,
): void {
  const mandatory = query.mandatoryIds.map((t) => postingMap.get(t) ?? []);
  if (mandatory.some((x) => !x.length)) return;
  const union = new Set<number>();
  for (const t of query.tokens) for (const n of postingMap.get(t) ?? []) union.add(n);
  const orders = [...union]
    .filter((n) => mandatory.every((list) => list.includes(n)))
    .sort((a, b) => a - b);
  for (const n of orders) {
    const present = query.tokens.filter((t) => (postingMap.get(t) ?? []).includes(n));
    const score = matchedTermScore(present, query.tokens.length);
    insertTop(refs, { doc, order: n, score }, query.limit);
  }
}

export class SegmentedShardReader {
  constructor(private readonly dir: string) {}
  async evidenceIndex(doc: SegmentedAttachmentSource): Promise<EvidenceIndex> {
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
    read: (
      doc: SegmentedAttachmentSource,
      index: EvidenceIndex,
      order: number,
    ) => Promise<NativeParsedBlock>,
  ): Promise<SegmentedCandidate[]> {
    const refs: CandidateRef[] = [];
    const literalGrams = query.literal ? [...gramSet(query.needle)] : [];
    for (const doc of documents.sort((a, b) => order(a.sourceId, b.sourceId))) {
      if (!mayMatch(doc, query, literalGrams)) continue;
      const shard = await this.postings(doc, query.literal),
        postingMap = new Map(shard.postings);
      if (query.literal) {
        const lists = literalGrams.map((g) => postingMap.get(g) ?? []);
        const orders = intersect(lists);
        if (!orders.length) continue;
        const index = await this.evidenceIndex(doc);
        for (const n of orders) {
          const block = await read(doc, index, n);
          const score = literalScore(block, query.needle);
          if (score !== null) insertTop(refs, { doc, order: n, score }, query.limit);
        }
        continue;
      }
      addTermReferences(refs, doc, query, postingMap);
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
        block: await read(ref.doc, index, ref.order),
        score: ref.score,
      });
    }
    return result;
  }
}
