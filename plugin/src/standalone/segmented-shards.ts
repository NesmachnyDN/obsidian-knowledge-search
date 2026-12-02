/** Deterministic shard encoding and Bloom membership for segmented attachment evidence. */
import { createHash } from 'node:crypto';
import { canonical } from '../advanced/protocol';
import { StandaloneError, hash } from './contracts';
import type { AttachmentSourceVersion } from './native-document';
import {
  EVIDENCE_INDEX_SCHEMA,
  TERM_SCHEMA,
  GRAM_SCHEMA,
  TERM_BLOOM_BYTES,
  GRAM_BLOOM_BYTES,
  MAX_EVIDENCE_BYTES,
  MAX_EVIDENCE_INDEX_BYTES,
  MAX_POSTINGS_BYTES,
  order,
  type SegmentedAttachmentSource,
  type EvidenceIndex,
  type PostingsShard,
} from './segmented-format';
const BLOOM_PROBES = 4;
export function gramSet(text: string): Set<string> {
  const result = new Set<string>();
  if (text.length < 3) {
    if (text.length) result.add(text);
    return result;
  }
  for (let i = 0; i <= text.length - 3; i++) result.add(text.slice(i, i + 3));
  return result;
}
function bloomAdd(bits: Buffer, value: string): void {
  const digest = createHash('sha256').update(value, 'utf8').digest(),
    size = bits.length * 8;
  for (let i = 0; i < BLOOM_PROBES; i++) {
    const bit = digest.readUInt32BE(i * 4) % size;
    bits[bit >>> 3]! |= 1 << (bit & 7);
  }
}
export function bloomHas(encoded: string, value: string): boolean {
  const bits = Buffer.from(encoded, 'base64url'),
    digest = createHash('sha256').update(value, 'utf8').digest(),
    size = bits.length * 8;
  for (let i = 0; i < BLOOM_PROBES; i++) {
    const bit = digest.readUInt32BE(i * 4) % size;
    if ((bits[bit >>> 3]! & (1 << (bit & 7))) === 0) return false;
  }
  return true;
}
function serializePostings(
  doc: AttachmentSourceVersion,
  schema: PostingsShard['schema'],
  postings: Map<string, number[]>,
): Buffer {
  return Buffer.from(
    JSON.stringify({
      schema,
      sourceId: doc.sourceId,
      sha256: doc.sha256,
      blockCount: doc.blocks.length,
      postings: [...postings].sort((a, b) => order(a[0], b[0])),
    } satisfies PostingsShard),
    'utf8',
  );
}
export function segmentedBytes(doc: AttachmentSourceVersion): {
  evidence: Buffer;
  evidenceIndex: Buffer;
  terms: Buffer;
  grams: Buffer;
  termBloom: string;
  gramBloom: string;
} {
  // A one-byte header keeps empty/failed source shards as regular non-empty
  // private files while offsets continue to address only JSONL block records.
  const evidenceParts: Buffer[] = [Buffer.from('\n')];
  const offsets = [1],
    records: string[] = [];
  const terms = new Map<string, number[]>(),
    grams = new Map<string, number[]>();
  const termBloom = Buffer.alloc(TERM_BLOOM_BYTES),
    gramBloom = Buffer.alloc(GRAM_BLOOM_BYTES);
  let total = 1;
  for (const block of doc.blocks) {
    const line = Buffer.from(JSON.stringify(block) + '\n', 'utf8');
    evidenceParts.push(line);
    total += line.length;
    offsets.push(total);
    records.push(hash(canonical(block)));
    for (const term of new Set(block.terms)) {
      bloomAdd(termBloom, term);
      const list = terms.get(term) ?? [];
      list.push(block.order);
      terms.set(term, list);
    }
    if (block.kind !== 'property' && block.kind !== 'blank')
      for (const gram of gramSet(block.originalText.toLowerCase())) {
        bloomAdd(gramBloom, gram);
        const list = grams.get(gram) ?? [];
        list.push(block.order);
        grams.set(gram, list);
      }
  }
  const evidence = Buffer.concat(evidenceParts);
  const evidenceIndex = Buffer.from(
    JSON.stringify({
      schema: EVIDENCE_INDEX_SCHEMA,
      sourceId: doc.sourceId,
      sha256: doc.sha256,
      blockCount: doc.blocks.length,
      offsets,
      records,
    } satisfies EvidenceIndex),
    'utf8',
  );
  const termBytes = serializePostings(doc, TERM_SCHEMA, terms);
  const gramBytes = serializePostings(doc, GRAM_SCHEMA, grams);
  if (
    evidence.length > MAX_EVIDENCE_BYTES ||
    evidenceIndex.length > MAX_EVIDENCE_INDEX_BYTES ||
    termBytes.length > MAX_POSTINGS_BYTES ||
    gramBytes.length > MAX_POSTINGS_BYTES
  )
    throw new StandaloneError('INDEX_LIMIT');
  return {
    evidence,
    evidenceIndex,
    terms: termBytes,
    grams: gramBytes,
    termBloom: termBloom.toString('base64url'),
    gramBloom: gramBloom.toString('base64url'),
  };
}
export function descriptor(
  doc: AttachmentSourceVersion,
  encoded: ReturnType<typeof segmentedBytes>,
): SegmentedAttachmentSource {
  const { evidence, evidenceIndex, terms, grams, termBloom, gramBloom } = encoded;
  const evidenceSha256 = hash(evidence),
    evidenceIndexSha256 = hash(evidenceIndex),
    termSha256 = hash(terms),
    gramSha256 = hash(grams);
  const { blocks, ...meta } = doc;
  return {
    ...meta,
    properties: [],
    wikiLinks: [],
    segmented: true,
    blockCount: blocks.length,
    termBloom,
    gramBloom,
    evidenceFile: `evidence-${evidenceSha256}.jsonl`,
    evidenceSha256,
    evidenceBytes: evidence.length,
    evidenceIndexFile: `evidence-index-${evidenceIndexSha256}.json`,
    evidenceIndexSha256,
    evidenceIndexBytes: evidenceIndex.length,
    termFile: `terms-${termSha256}.json`,
    termSha256,
    termBytes: terms.length,
    gramFile: `grams-${gramSha256}.json`,
    gramSha256,
    gramBytes: grams.length,
  };
}
