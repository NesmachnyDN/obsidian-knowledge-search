/** Persisted segmented index format, identity and strict admission. No filesystem I/O. */
import { canonical } from '../advanced/protocol';
import { segmentedMarkdownBlockCount } from './segmented-markdown';
import {
  BOUNDS,
  MIXED_SCHEMA,
  StandaloneError,
  hash,
  isDigest,
  isRecord,
  validDocumentPath,
  validPath,
  type ExtractionStatus,
  type MarkdownSourceVersion,
} from './contracts';
import { validAttachmentIdentity, type AttachmentSourceVersion } from './native-document';
import type { AttachmentFormat } from './document-formats';
import type { ExtractionProfile } from '../advanced/extraction-protocol';
import type { AttachmentIdentity } from './attachment-extraction';
const MANIFEST_SCHEMA = 'oks-p15-segmented-generation-v3' as const;
export const EVIDENCE_INDEX_SCHEMA = 'oks-p15-source-evidence-index-v1' as const;
export const TERM_SCHEMA = 'oks-p15-source-term-postings-v1' as const;
export const GRAM_SCHEMA = 'oks-p15-source-gram-postings-v1' as const;
export const TERM_BLOOM_BYTES = 1024;
export const GRAM_BLOOM_BYTES = 4096;
export const SEGMENTED_RESOURCE_LIMITS = Object.freeze({
  // Measured P1.5 corpus: ~98 MiB manifest, 2.7 GiB store, max evidence 45.9 MiB,
  // max evidence-index 2.8 MiB and max postings 6.3 MiB. Keep bounded growth
  // headroom without allowing a single query shard or derivative corpus to grow
  // to the historical multi-GiB theoretical envelope.
  manifestBytes: 256 * 1024 * 1024,
  evidenceBytes: 96 * 1024 * 1024,
  evidenceIndexBytes: 16 * 1024 * 1024,
  postingsBytes: 16 * 1024 * 1024,
  totalBytes: 8 * 1024 * 1024 * 1024,
});
export const MAX_MANIFEST_BYTES = SEGMENTED_RESOURCE_LIMITS.manifestBytes;
export const MAX_POSTINGS_BYTES = SEGMENTED_RESOURCE_LIMITS.postingsBytes;
export const MAX_EVIDENCE_INDEX_BYTES = SEGMENTED_RESOURCE_LIMITS.evidenceIndexBytes;
export const MAX_EVIDENCE_BYTES = SEGMENTED_RESOURCE_LIMITS.evidenceBytes;
const MAX_TOTAL_BYTES = SEGMENTED_RESOURCE_LIMITS.totalBytes;
export function segmentedManifestAdmission(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_MANIFEST_BYTES)
    throw new StandaloneError('INDEX_LIMIT');
}
export function segmentedDiskAdmission(currentBytes: number, writeBytes: number): void {
  if (
    !Number.isSafeInteger(currentBytes) ||
    currentBytes < 0 ||
    !Number.isSafeInteger(writeBytes) ||
    writeBytes < 0 ||
    currentBytes > MAX_TOTAL_BYTES ||
    writeBytes > MAX_TOTAL_BYTES - currentBytes
  )
    throw new StandaloneError('INDEX_LIMIT');
}

export type SegmentedAttachmentSource = {
  segmented: true;
  sourceId: string;
  vaultRelativePath: string;
  sha256: string;
  sourceType: AttachmentFormat;
  scopeId: string;
  extractionStatus: ExtractionStatus;
  profileId: ExtractionProfile;
  properties: [];
  wikiLinks: [];
  diagnostics: string[];
  pageCount: number | null;
  attachmentIdentity: AttachmentIdentity;
  blockCount: number;
  termBloom: string;
  gramBloom: string;
  evidenceFile: string;
  evidenceSha256: string;
  evidenceBytes: number;
  evidenceIndexFile: string;
  evidenceIndexSha256: string;
  evidenceIndexBytes: number;
  termFile: string;
  termSha256: string;
  termBytes: number;
  gramFile: string;
  gramSha256: string;
  gramBytes: number;
};
export type MixedDocument = MarkdownSourceVersion | SegmentedAttachmentSource;
export type SegmentedGeneration = {
  schemaVersion: typeof MIXED_SCHEMA;
  manifestSchema: typeof MANIFEST_SCHEMA;
  rootId: string;
  generationId: string;
  publishedAt: string;
  sourceVersionSet: { sourceId: string; sha256: string }[];
  lexicalIndexId: typeof MIXED_SCHEMA;
  readiness: 'ready';
  documents: MixedDocument[];
};
export type MixedInput =
  MarkdownSourceVersion | AttachmentSourceVersion | SegmentedAttachmentSource;
export type EvidenceIndex = {
  schema: typeof EVIDENCE_INDEX_SCHEMA;
  sourceId: string;
  sha256: string;
  blockCount: number;
  offsets: number[];
  records: string[];
};
export type PostingsShard = {
  schema: typeof TERM_SCHEMA | typeof GRAM_SCHEMA;
  sourceId: string;
  sha256: string;
  blockCount: number;
  postings: [string, number[]][];
};
export const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const attachment = (d: MixedDocument): d is SegmentedAttachmentSource =>
  d.sourceType !== 'markdown';
export const segmentedAttachment = (d: unknown): d is SegmentedAttachmentSource =>
  isRecord(d) && d.segmented === true && d.sourceType !== 'markdown';
export const mixedBlockCount = (d: MixedDocument | MixedInput): number =>
  segmentedAttachment(d) ? d.blockCount : d.blocks.length;

function validBloom(value: unknown, bytes: number): value is string {
  if (typeof value !== 'string' || value.length < 1 || !/^[A-Za-z0-9_-]+$/.test(value))
    return false;
  try {
    const decoded = Buffer.from(value, 'base64url');
    return decoded.length === bytes && decoded.toString('base64url') === value;
  } catch {
    return false;
  }
}
function generationIdentity(rootId: string, documents: MixedDocument[]): string {
  return hash(
    canonical({
      schemaVersion: MIXED_SCHEMA,
      manifestSchema: MANIFEST_SCHEMA,
      rootId,
      documents,
    }),
  );
}

export function createManifest(rootId: string, docs: MixedDocument[]): SegmentedGeneration {
  const generationId = generationIdentity(rootId, docs);
  const generation: SegmentedGeneration = {
    schemaVersion: MIXED_SCHEMA,
    manifestSchema: MANIFEST_SCHEMA,
    rootId: rootId,
    generationId,
    publishedAt: new Date().toISOString(),
    sourceVersionSet: docs.map((d) => ({
      sourceId: d.sourceId,
      sha256: d.sha256,
    })),
    lexicalIndexId: MIXED_SCHEMA,
    readiness: 'ready',
    documents: docs,
  };
  validateSegmentedGeneration(generation, rootId);
  return generation;
}
export function segmentedGenerationId(rootId: string, documents: MixedDocument[]): string {
  return generationIdentity(
    rootId,
    [...documents].sort((a, b) => order(a.sourceId, b.sourceId)),
  );
}
function boundedInteger(value: unknown, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
}
function validateDescriptor(v: unknown, rootId: string): asserts v is SegmentedAttachmentSource {
  if (
    !exact(v, [
      'sourceId',
      'vaultRelativePath',
      'sha256',
      'sourceType',
      'scopeId',
      'extractionStatus',
      'profileId',
      'properties',
      'wikiLinks',
      'diagnostics',
      'pageCount',
      'attachmentIdentity',
      'segmented',
      'blockCount',
      'termBloom',
      'gramBloom',
      'evidenceFile',
      'evidenceSha256',
      'evidenceBytes',
      'evidenceIndexFile',
      'evidenceIndexSha256',
      'evidenceIndexBytes',
      'termFile',
      'termSha256',
      'termBytes',
      'gramFile',
      'gramSha256',
      'gramBytes',
    ])
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
  if (
    v.segmented !== true ||
    !validDocumentPath(v.sourceId) ||
    validPath(v.sourceId) ||
    v.vaultRelativePath !== v.sourceId ||
    v.scopeId !== rootId ||
    !isDigest(v.sha256) ||
    !validAttachmentIdentity(v.attachmentIdentity) ||
    v.profileId !== v.attachmentIdentity.profileId ||
    !Array.isArray(v.properties) ||
    v.properties.length !== 0 ||
    !Array.isArray(v.wikiLinks) ||
    v.wikiLinks.length !== 0
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
  validateDescriptorContent(v);
}
function validateDescriptorContent(v: Record<string, unknown>): void {
  if (
    !Array.isArray(v.diagnostics) ||
    !v.diagnostics.every((x) => typeof x === 'string') ||
    !boundedInteger(v.blockCount, 0, BOUNDS.practicalBlocksPerSource) ||
    !validBloom(v.termBloom, TERM_BLOOM_BYTES) ||
    !validBloom(v.gramBloom, GRAM_BLOOM_BYTES)
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
  validateDescriptorFiles(v);
}
function validateDescriptorFiles(v: Record<string, unknown>): void {
  if (
    !isDigest(v.evidenceSha256) ||
    v.evidenceFile !== `evidence-${v.evidenceSha256}.jsonl` ||
    !isDigest(v.evidenceIndexSha256) ||
    v.evidenceIndexFile !== `evidence-index-${v.evidenceIndexSha256}.json` ||
    !isDigest(v.termSha256) ||
    v.termFile !== `terms-${v.termSha256}.json` ||
    !isDigest(v.gramSha256) ||
    v.gramFile !== `grams-${v.gramSha256}.json` ||
    !boundedInteger(v.evidenceBytes, 1, MAX_EVIDENCE_BYTES) ||
    !boundedInteger(v.evidenceIndexBytes, 1, MAX_EVIDENCE_INDEX_BYTES) ||
    !boundedInteger(v.termBytes, 1, MAX_POSTINGS_BYTES) ||
    !boundedInteger(v.gramBytes, 1, MAX_POSTINGS_BYTES)
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
}
function validateManifestEnvelope(
  v: unknown,
  rootId: string,
): asserts v is Record<string, unknown> & { documents: unknown[]; sourceVersionSet: unknown[] } {
  if (
    !exact(v, [
      'schemaVersion',
      'manifestSchema',
      'rootId',
      'generationId',
      'publishedAt',
      'sourceVersionSet',
      'lexicalIndexId',
      'readiness',
      'documents',
    ])
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
  if (
    v.schemaVersion !== MIXED_SCHEMA ||
    v.manifestSchema !== MANIFEST_SCHEMA ||
    v.rootId !== rootId ||
    !isDigest(v.generationId) ||
    v.lexicalIndexId !== MIXED_SCHEMA ||
    v.readiness !== 'ready' ||
    typeof v.publishedAt !== 'string' ||
    Number.isNaN(Date.parse(v.publishedAt)) ||
    !Array.isArray(v.documents) ||
    v.documents.length > BOUNDS.practicalSources ||
    !Array.isArray(v.sourceVersionSet) ||
    v.sourceVersionSet.length !== v.documents.length
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
}
export function validateSegmentedGeneration(
  v: unknown,
  rootId: string,
): asserts v is SegmentedGeneration {
  validateManifestEnvelope(v, rootId);
  const docs = v.documents as unknown[];
  const paths = new Set<string>();
  let blocks = 0;
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i],
      entry = v.sourceVersionSet[i];
    if (segmentedAttachment(d)) {
      validateDescriptor(d, rootId);
      blocks += d.blockCount;
    } else {
      blocks += segmentedMarkdownBlockCount(d, rootId);
    }
    const doc = d as MixedDocument;
    if (
      paths.has(doc.sourceId) ||
      !isRecord(entry) ||
      entry.sourceId !== doc.sourceId ||
      entry.sha256 !== doc.sha256
    )
      throw new StandaloneError('INDEX_INCOMPATIBLE');
    paths.add(doc.sourceId);
    if (blocks > BOUNDS.practicalBlocks) throw new StandaloneError('INDEX_INCOMPATIBLE');
  }
  if (generationIdentity(rootId, docs as MixedDocument[]) !== v.generationId)
    throw new StandaloneError('INDEX_INCOMPATIBLE');
}

export function validateEvidenceIndex(v: unknown, doc: SegmentedAttachmentSource): EvidenceIndex {
  if (
    !exact(v, ['schema', 'sourceId', 'sha256', 'blockCount', 'offsets', 'records']) ||
    v.schema !== EVIDENCE_INDEX_SCHEMA ||
    v.sourceId !== doc.sourceId ||
    v.sha256 !== doc.sha256 ||
    v.blockCount !== doc.blockCount ||
    !Array.isArray(v.offsets) ||
    v.offsets.length !== doc.blockCount + 1 ||
    v.offsets[0] !== 1 ||
    v.offsets.at(-1) !== doc.evidenceBytes ||
    !v.offsets.every(
      (n, i, a) =>
        Number.isSafeInteger(n) && Number(n) >= 0 && (i === 0 || Number(n) > Number(a[i - 1])),
    ) ||
    !Array.isArray(v.records) ||
    v.records.length !== doc.blockCount ||
    !v.records.every(isDigest)
  )
    throw new StandaloneError('INDEX_CORRUPT');
  return v as EvidenceIndex;
}
export function validatePostings(
  v: unknown,
  doc: SegmentedAttachmentSource,
  literal: boolean,
): PostingsShard {
  const schema = literal ? GRAM_SCHEMA : TERM_SCHEMA;
  if (
    !exact(v, ['schema', 'sourceId', 'sha256', 'blockCount', 'postings']) ||
    v.schema !== schema ||
    v.sourceId !== doc.sourceId ||
    v.sha256 !== doc.sha256 ||
    v.blockCount !== doc.blockCount ||
    !Array.isArray(v.postings)
  )
    throw new StandaloneError('INDEX_CORRUPT');
  if (
    !v.postings.every(
      (item) =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === 'string' &&
        (!literal || (item[0].length >= 1 && item[0].length <= 3)) &&
        Array.isArray(item[1]) &&
        item[1].length <= doc.blockCount &&
        item[1].every(
          (n: number, i: number, a: number[]) =>
            Number.isSafeInteger(n) && n >= 0 && n < doc.blockCount && (i === 0 || n > a[i - 1]!),
        ),
    )
  )
    throw new StandaloneError('INDEX_CORRUPT');
  return v as PostingsShard;
}
