/** Pure response projections over already admitted engine state. Source reads,
 * freshness checks, range validation, and lifecycle fences remain with the engine. */
import {
  StandaloneError,
  type EvidenceHit,
  type ExtractionStatus,
  type LexicalLocator,
  type SourceLocator,
  type TypedProperty,
} from './contracts';
import type { AttachmentCardRef } from './attachment-cards';
import type { AttachmentFormat } from './document-formats';

type HitInput = {
  sourceId: string;
  sourceSha256: string;
  originalExcerpt: string;
  locator: LexicalLocator;
  rank: number;
  indexGenerationId: string;
  score: number;
  headings: readonly string[];
  wikiLinks: readonly string[];
  properties: TypedProperty[];
  attachment?: {
    status: ExtractionStatus;
    format: AttachmentFormat;
    linkedCards: AttachmentCardRef[];
    linkedCardsOmitted: number;
  };
};

/** Build a detached evidence value; it grants neither source nor navigation authority. */
export function assembleEvidenceHit(input: HitInput): EvidenceHit {
  const hit: EvidenceHit = {
    sourceId: input.sourceId,
    sourceSha256: input.sourceSha256,
    originalExcerpt: input.originalExcerpt,
    sourceLocators: [
      input.locator.locatorKind === 'markdown'
        ? { ...input.locator }
        : structuredClone(input.locator),
    ],
    rank: input.rank,
    lexicalRank: input.rank,
    retrievalMode: 'lexical',
    indexGenerationId: input.indexGenerationId,
    score: input.score,
    headings: [...input.headings],
    wikiLinks: [...input.wikiLinks],
    properties: structuredClone(input.properties),
  };
  if (input.attachment) {
    hit.attachmentStatus = input.attachment.status;
    hit.sourceFormat = input.attachment.format;
    hit.linkedCards = structuredClone(input.attachment.linkedCards);
    hit.linkedCardsOmitted = input.attachment.linkedCardsOmitted;
  }
  return hit;
}

/** Preserve the lexical line/offset contract; navigation uses its separate verifier. */
export function markdownEvidenceExcerpt(
  bytes: Uint8Array,
  loc: SourceLocator,
  expected: string,
): string {
  const excerptBytes = bytes.subarray(loc.byteStart, loc.byteEnd);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const original = new TextDecoder('utf-8', { fatal: true }).decode(excerptBytes);
  const prefix = text.slice(
    0,
    Buffer.from(bytes).subarray(0, loc.byteStart).toString('utf8').length,
  );
  const line = prefix.split(/\r\n|\r|\n/).length;
  if (
    original !== expected ||
    line !== loc.lineStart ||
    [...prefix].length !== loc.charStart ||
    [...original].length !== loc.charEnd - loc.charStart ||
    loc.lineEnd !== loc.lineStart
  ) {
    throw new StandaloneError('EVIDENCE_INCOMPLETE');
  }
  return original;
}
