/** Resource-bounded mixed-generation persistence.
 *
 * Markdown keeps the accepted monolithic generation.  Attachment evidence is
 * stored as immutable JSONL, one source per shard. Term postings, literal-trigram
 * postings and evidence offsets/digests are separate bounded sidecars so each
 * query reads only the structures it needs. The active manifest contains only
 * Markdown documents and attachment descriptors. Selected evidence records are
 * random-read from JSONL; no corpus-sized attachment object is parsed.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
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
  type SourceVersion,
} from './contracts';
import {
  validateAttachmentDocument,
  validAttachmentIdentity,
  type AttachmentSourceVersion,
  type NativeParsedBlock,
} from './native-document';
import type { AttachmentFormat } from './document-formats';
import type { ExtractionProfile } from '../advanced/extraction-protocol';
import type { AttachmentIdentity } from './attachment-extraction';

const MANIFEST_SCHEMA = 'oks-p15-segmented-generation-v3' as const;
const EVIDENCE_INDEX_SCHEMA = 'oks-p15-source-evidence-index-v1' as const;
const TERM_SCHEMA = 'oks-p15-source-term-postings-v1' as const;
const GRAM_SCHEMA = 'oks-p15-source-gram-postings-v1' as const;
const TERM_BLOOM_BYTES = 1024,
  GRAM_BLOOM_BYTES = 4096,
  BLOOM_PROBES = 4;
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
const MAX_MANIFEST_BYTES = SEGMENTED_RESOURCE_LIMITS.manifestBytes;
const MAX_POSTINGS_BYTES = SEGMENTED_RESOURCE_LIMITS.postingsBytes;
const MAX_EVIDENCE_INDEX_BYTES = SEGMENTED_RESOURCE_LIMITS.evidenceIndexBytes;
const MAX_EVIDENCE_BYTES = SEGMENTED_RESOURCE_LIMITS.evidenceBytes;
const MAX_TOTAL_BYTES = SEGMENTED_RESOURCE_LIMITS.totalBytes;
const MAX_GENERATIONS = 4;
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
type EvidenceIndex = {
  schema: typeof EVIDENCE_INDEX_SCHEMA;
  sourceId: string;
  sha256: string;
  blockCount: number;
  offsets: number[];
  records: string[];
};
type PostingsShard = {
  schema: typeof TERM_SCHEMA | typeof GRAM_SCHEMA;
  sourceId: string;
  sha256: string;
  blockCount: number;
  postings: [string, number[]][];
};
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

type Pointer = {
  schemaVersion: typeof MIXED_SCHEMA;
  rootId: string;
  generationId: string;
  contentSha256: string;
};
type ManifestBody = Omit<SegmentedGeneration, 'publishedAt' | 'generationId'>;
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
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const samePointer = (a: Pointer | null, b: Pointer | null): boolean =>
  a === null || b === null
    ? a === b
    : a.schemaVersion === b.schemaVersion &&
      a.rootId === b.rootId &&
      a.generationId === b.generationId &&
      a.contentSha256 === b.contentSha256;
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const attachment = (d: MixedDocument): d is SegmentedAttachmentSource =>
  d.sourceType !== 'markdown';
export const segmentedAttachment = (d: unknown): d is SegmentedAttachmentSource =>
  isRecord(d) && d.segmented === true && d.sourceType !== 'markdown';
export const mixedBlockCount = (d: MixedDocument | MixedInput): number =>
  segmentedAttachment(d) ? d.blockCount : d.blocks.length;

async function privateDir(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new StandaloneError('CACHE_PATH_INVALID');
  await mkdir(path, { recursive: true, mode: 0o700 });
  const s = await lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink() || (s.mode & 0o077) !== 0)
    throw new StandaloneError('CACHE_PATH_REJECTED');
}
async function syncDir(path: string): Promise<void> {
  const fd = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}
async function readBounded(path: string, max: number): Promise<Buffer | null> {
  let fd;
  try {
    fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (absent(e)) return null;
    throw e;
  }
  try {
    const before = await fd.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > max)
      throw new StandaloneError('INDEX_CORRUPT');
    const out = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < out.length) {
      const r = await fd.read(out, offset, out.length - offset, offset);
      if (!r.bytesRead) break;
      offset += r.bytesRead;
    }
    const after = await fd.stat();
    if (
      offset !== out.length ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw new StandaloneError('INDEX_CORRUPT');
    return out;
  } finally {
    await fd.close();
  }
}
async function atomic(
  dir: string,
  name: string,
  data: Buffer,
  beforeRename?: () => void,
  afterRename?: () => void,
): Promise<void> {
  const stage = join(dir, '.stage-' + randomUUID());
  const fd = await open(
    stage,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await fd.writeFile(data);
      await fd.sync();
    } finally {
      await fd.close();
    }
    // No await may separate this cancellation boundary from rename.
    beforeRename?.();
    await rename(stage, join(dir, name));
    // Rename is already visible. Promote before directory durability can fail.
    afterRename?.();
    await syncDir(dir);
  } catch (e) {
    await fd.close().catch(() => {});
    await unlink(stage).catch(() => {});
    throw e;
  }
}
function gramSet(text: string): Set<string> {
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
function bloomHas(encoded: string, value: string): boolean {
  const bits = Buffer.from(encoded, 'base64url'),
    digest = createHash('sha256').update(value, 'utf8').digest(),
    size = bits.length * 8;
  for (let i = 0; i < BLOOM_PROBES; i++) {
    const bit = digest.readUInt32BE(i * 4) % size;
    if ((bits[bit >>> 3]! & (1 << (bit & 7))) === 0) return false;
  }
  return true;
}
function segmentedBytes(doc: AttachmentSourceVersion): {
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
  const termBytes = Buffer.from(
    JSON.stringify({
      schema: TERM_SCHEMA,
      sourceId: doc.sourceId,
      sha256: doc.sha256,
      blockCount: doc.blocks.length,
      postings: [...terms].sort((a, b) => order(a[0], b[0])),
    } satisfies PostingsShard),
    'utf8',
  );
  const gramBytes = Buffer.from(
    JSON.stringify({
      schema: GRAM_SCHEMA,
      sourceId: doc.sourceId,
      sha256: doc.sha256,
      blockCount: doc.blocks.length,
      postings: [...grams].sort((a, b) => order(a[0], b[0])),
    } satisfies PostingsShard),
    'utf8',
  );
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
function descriptor(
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
function generationIdentity(rootId: string, documents: MixedDocument[]): string {
  return hash(
    canonical({ schemaVersion: MIXED_SCHEMA, manifestSchema: MANIFEST_SCHEMA, rootId, documents }),
  );
}
export function segmentedGenerationId(rootId: string, documents: MixedDocument[]): string {
  return generationIdentity(
    rootId,
    [...documents].sort((a, b) => order(a.sourceId, b.sourceId)),
  );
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
    ]) ||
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
    v.wikiLinks.length !== 0 ||
    !Array.isArray(v.diagnostics) ||
    !v.diagnostics.every((x) => typeof x === 'string') ||
    !Number.isSafeInteger(v.blockCount) ||
    Number(v.blockCount) < 0 ||
    Number(v.blockCount) > BOUNDS.practicalBlocksPerSource ||
    !validBloom(v.termBloom, TERM_BLOOM_BYTES) ||
    !validBloom(v.gramBloom, GRAM_BLOOM_BYTES) ||
    !isDigest(v.evidenceSha256) ||
    v.evidenceFile !== `evidence-${v.evidenceSha256}.jsonl` ||
    !isDigest(v.evidenceIndexSha256) ||
    v.evidenceIndexFile !== `evidence-index-${v.evidenceIndexSha256}.json` ||
    !isDigest(v.termSha256) ||
    v.termFile !== `terms-${v.termSha256}.json` ||
    !isDigest(v.gramSha256) ||
    v.gramFile !== `grams-${v.gramSha256}.json` ||
    !Number.isSafeInteger(v.evidenceBytes) ||
    Number(v.evidenceBytes) < 1 ||
    Number(v.evidenceBytes) > MAX_EVIDENCE_BYTES ||
    !Number.isSafeInteger(v.evidenceIndexBytes) ||
    Number(v.evidenceIndexBytes) < 1 ||
    Number(v.evidenceIndexBytes) > MAX_EVIDENCE_INDEX_BYTES ||
    !Number.isSafeInteger(v.termBytes) ||
    Number(v.termBytes) < 1 ||
    Number(v.termBytes) > MAX_POSTINGS_BYTES ||
    !Number.isSafeInteger(v.gramBytes) ||
    Number(v.gramBytes) < 1 ||
    Number(v.gramBytes) > MAX_POSTINGS_BYTES
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
}
export function validateSegmentedGeneration(
  v: unknown,
  rootId: string,
): asserts v is SegmentedGeneration {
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
    ]) ||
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

function validateEvidenceIndex(v: unknown, doc: SegmentedAttachmentSource): EvidenceIndex {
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
function validatePostings(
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
    let v: unknown;
    try {
      v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      throw new StandaloneError('INDEX_CORRUPT');
    }
    if (isRecord(v) && v.rootId !== this.rootId)
      throw new StandaloneError('VAULT_IDENTITY_CHANGED');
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
    // atomic() writes a staged copy before rename, so admission is against the
    // complete current directory plus the transient write, not merely net growth.
    segmentedDiskAdmission(this.diskBytes, data.length);
    await atomic(this.dir, name, data, undefined, () => {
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
    const generationId = generationIdentity(this.rootId, docs);
    const generation: SegmentedGeneration = {
      schemaVersion: MIXED_SCHEMA,
      manifestSchema: MANIFEST_SCHEMA,
      rootId: this.rootId,
      generationId,
      publishedAt: new Date().toISOString(),
      sourceVersionSet: docs.map((d) => ({ sourceId: d.sourceId, sha256: d.sha256 })),
      lexicalIndexId: MIXED_SCHEMA,
      readiness: 'ready',
      documents: docs,
    };
    validateSegmentedGeneration(generation, this.rootId);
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
      await atomic(this.dir, 'CURRENT', currentBytes, begin, () => {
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
    const refs: { doc: SegmentedAttachmentSource; order: number; score: number }[] = [];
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
          if (block.kind === 'property' || block.kind === 'blank') continue;
          const text = block.originalText.toLowerCase();
          let at = text.indexOf(query.needle),
            occurrences = 0;
          if (at < 0) continue;
          for (
            ;
            at >= 0 && occurrences < 16;
            at = text.indexOf(query.needle, at + query.needle.length)
          )
            occurrences++;
          insertTop(refs, { doc, order: n, score: 5 + occurrences }, query.limit);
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
        const score =
          present.reduce(
            (sum, t) => sum + (t.includes('-') || t.includes('/') || t.includes('.') ? 8 : 2),
            0,
          ) +
          present.length / query.tokens.length;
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
