/** Versioned projection of admitted source-only extraction into the one lexical generation. */
import { BOUNDS, StandaloneError } from './shared';
import {
  hash,
  isDigest,
  isRecord,
  validDocumentPath,
  type ExtractionStatus,
  type TypedProperty,
} from './source-contracts';
import {
  canonical,
  sha,
  validateProjectedSource,
  type IngestBlock,
  type IngestLocator,
  type IngestSource,
} from '../advanced/protocol';
import type { ExtractionProfile } from '../advanced/extraction-protocol';
import type { CachedExtraction, AttachmentIdentity } from './attachment-extraction';
import { terms } from './markdown-parse';
import { formatForProfile, isExtractionProfile, type AttachmentFormat } from './document-formats';

export const NATIVE_LOCATOR_VERSION = 'oks-p1-native-locator-v1' as const;
export type NativeLocator = IngestLocator & {
  locatorVersion: typeof NATIVE_LOCATOR_VERSION;
  locatorKind: 'native' | 'unavailable';
  byteStart: null;
  byteEnd: null;
  charStart: null;
  charEnd: null;
  lineStart: null;
  lineEnd: null;
};
export type NativeParsedBlock = Omit<IngestBlock, 'locator'> & {
  locator: NativeLocator;
  terms: string[];
};
export type AttachmentSourceVersion = {
  sourceId: string;
  vaultRelativePath: string;
  sha256: string;
  sourceType: AttachmentFormat;
  scopeId: string;
  extractionStatus: ExtractionStatus;
  profileId: ExtractionProfile;
  properties: TypedProperty[];
  wikiLinks: string[];
  diagnostics: string[];
  blocks: NativeParsedBlock[];
  pageCount: number | null;
  attachmentIdentity: AttachmentIdentity;
};
const invalid = (): never => {
  throw new StandaloneError('INDEX_INCOMPATIBLE');
};
export function validAttachmentIdentity(value: unknown): value is AttachmentIdentity {
  return (
    isRecord(value) &&
    Object.keys(value).length === 5 &&
    value.schema === 'oks-p1-attachment-cache-v1' &&
    isExtractionProfile(value.profileId) &&
    [value.optionsDigest, value.buildId, value.runtimeId].every(isDigest)
  );
}
function nativeLocator(loc: IngestLocator): NativeLocator {
  if (
    loc.locatorKind === 'markdown' ||
    [loc.byteStart, loc.byteEnd, loc.charStart, loc.charEnd, loc.lineStart, loc.lineEnd].some(
      (v) => v !== null,
    )
  )
    invalid();
  return { ...structuredClone(loc), locatorVersion: NATIVE_LOCATOR_VERSION } as NativeLocator;
}
// Cache snapshots use canonical key order; a fresh route must have exactly the
// same representation in the existing JSON-based generation identity.
function stableIdentity(identity: AttachmentIdentity): AttachmentIdentity {
  const { schema, profileId, optionsDigest, buildId, runtimeId } = identity;
  return { schema, profileId, optionsDigest, buildId, runtimeId };
}
function projected(source: IngestSource, identity: AttachmentIdentity): AttachmentSourceVersion {
  const type = formatForProfile(identity.profileId);
  if (
    !type ||
    source.sourceType !== type ||
    source.profileId !== identity.profileId ||
    source.properties.length ||
    source.wikiLinks.length ||
    source.blocks.length > BOUNDS.practicalBlocksPerSource
  )
    return invalid();
  return {
    ...source,
    sourceType: type,
    profileId: identity.profileId,
    properties: [],
    wikiLinks: [],
    attachmentIdentity: stableIdentity(identity),
    blocks: source.blocks.map((block) => {
      if (block.wikiLinks.length) invalid();
      return {
        ...structuredClone(block),
        locator: nativeLocator(block.locator),
        terms: terms(block.originalText),
      };
    }),
  };
}
export function attachmentDocument(
  entry: CachedExtraction,
  rootId: string,
  raw: Uint8Array,
): AttachmentSourceVersion {
  if (hash(raw) !== entry.sha256 || !validAttachmentIdentity(entry.identity)) invalid();
  const reply = entry.reply;
  const type = formatForProfile(entry.identity.profileId) ?? invalid();
  if (reply.source === null) {
    if (reply.status !== 'failed' && reply.status !== 'unsupported') invalid();
    const failed: AttachmentSourceVersion = {
      sourceId: entry.sourceId,
      vaultRelativePath: entry.sourceId,
      sha256: entry.sha256,
      sourceType: type,
      scopeId: rootId,
      extractionStatus: reply.status,
      profileId: entry.identity.profileId,
      properties: [],
      wikiLinks: [],
      diagnostics: [reply.error ?? 'EXTRACTION_FAILED'],
      blocks: [],
      pageCount: null,
      attachmentIdentity: stableIdentity(entry.identity),
    };
    validateAttachmentDocument(failed, rootId);
    return failed;
  }
  const doc = projected(reply.source, entry.identity);
  validateAttachmentDocument(doc, rootId);
  if (
    doc.sha256 !== entry.sha256 ||
    doc.sourceId !== entry.sourceId ||
    doc.extractionStatus !== reply.status
  )
    invalid();
  return doc;
}
/** Strict re-projection of recovered native records: no invented Markdown offsets,
 * no inherited card metadata, exact version/format and deterministic lexical terms. */
export function validateAttachmentDocument(
  input: unknown,
  rootId: string,
): asserts input is AttachmentSourceVersion {
  if (
    !isRecord(input) ||
    Object.keys(input).length !== 13 ||
    !validDocumentPath(input.sourceId) ||
    !isDigest(input.sha256) ||
    input.sourceId !== input.vaultRelativePath ||
    input.scopeId !== rootId ||
    !validAttachmentIdentity(input.attachmentIdentity) ||
    input.profileId !== input.attachmentIdentity.profileId ||
    !Array.isArray(input.blocks) ||
    !Array.isArray(input.properties) ||
    input.properties.length ||
    !Array.isArray(input.wikiLinks) ||
    input.wikiLinks.length ||
    !Array.isArray(input.diagnostics) ||
    input.diagnostics.length > 256
  )
    invalid();
  const doc = input as AttachmentSourceVersion;
  if (
    doc.sourceType !== formatForProfile(doc.profileId) ||
    !doc.sourceId.toLowerCase().endsWith('.' + doc.sourceType)
  )
    invalid();
  if (doc.extractionStatus === 'failed' || doc.extractionStatus === 'unsupported') {
    if (
      doc.blocks.length ||
      doc.pageCount !== null ||
      doc.diagnostics.length !== 1 ||
      ![
        'SOURCE_REJECTED',
        'SOURCE_STALE',
        'ADVANCED_RESOURCE_REFUSED',
        'ADVANCED_TIMEOUT',
        'EXTRACTION_FAILED',
      ].includes(doc.diagnostics[0]!)
    )
      invalid();
    return;
  }
  if (!['ok', 'partial', 'empty'].includes(doc.extractionStatus)) invalid();
  try {
    const { attachmentIdentity, ...rest } = doc;
    const source = {
      ...rest,
      blocks: doc.blocks.map((block) => {
        const { terms: lexical, locator, ...body } = block;
        const { locatorVersion, ...original } = locator;
        if (
          locatorVersion !== NATIVE_LOCATOR_VERSION ||
          canonical(lexical) !== canonical(terms(block.originalText)) ||
          block.blockId !==
            sha(canonical([doc.sha256, doc.profileId, block.order, block.kind, block.originalText]))
        )
          invalid();
        return { ...body, locator: original };
      }),
    };
    const verified = validateProjectedSource(
      source,
      {
        sourcePath: doc.sourceId,
        expectedSha256: doc.sha256,
        scopeId: rootId,
        profileId: doc.profileId,
      },
      doc.extractionStatus,
      BOUNDS.practicalBlocksPerSource,
    );
    if (canonical(projected(verified, attachmentIdentity)) !== canonical(doc)) invalid();
  } catch {
    invalid();
  }
}
