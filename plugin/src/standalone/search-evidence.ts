/**
 * Authenticate and project lexical candidates against live originals. This
 * operation owns no generation, scope, or publication state: callers retain
 * those fences and provide the current-authority checks at every read cut.
 */
import {
  hash,
  StandaloneError,
  type EvidenceHit,
  type OriginalRange,
  type Predicate,
  type SearchRequest,
} from './contracts';
import type { AttachmentPort } from './attachment-port';
import type { AttachmentAuthority } from './attachment-extraction';
import {
  filterAttachmentCards,
  verifyAttachmentCard,
  MAX_LINKED_CARDS,
  type AttachmentCardRef,
  type AttachmentLinkResolver,
  type AttachmentCardCandidate,
} from './attachment-cards';
import { containsLocator } from './selection-range';
import { verifySpan } from './evidence-verification';
import { assembleEvidenceHit, markdownEvidenceExcerpt } from './evidence-projection';
import type { LexicalCandidate } from './lexical-candidates';
import type { SourceProvider } from './source';

type Cards = { refs: AttachmentCardRef[]; omitted: number; stale: number };

export type SearchEvidenceInput = {
  candidates: readonly LexicalCandidate[];
  documents: readonly LexicalCandidate['doc'][];
  provider: SourceProvider;
  attachments: AttachmentPort | undefined;
  resolveAttachmentLink: AttachmentLinkResolver | undefined;
  authority: AttachmentAuthority;
  current: () => boolean;
  requireCurrent: () => void;
  generationId: string;
  request: SearchRequest;
  range: Readonly<OriginalRange> | undefined;
  predicates: Predicate[];
  cardFilter: boolean;
  cardIndex: ReadonlyMap<string, readonly AttachmentCardCandidate[]>;
};

export type SearchEvidenceResult = { hits: EvidenceHit[]; stale: number; nativeVerified: boolean };

/** Verify source bytes before admitting a candidate, once per source. */
async function freshSource(
  candidate: LexicalCandidate,
  input: SearchEvidenceInput,
): Promise<Uint8Array | null> {
  input.requireCurrent();
  let bytes: Uint8Array | null;
  try {
    const read = await input.provider.read(candidate.doc.sourceId);
    input.requireCurrent();
    bytes = hash(read) === candidate.doc.sha256 ? read : null;
  } catch {
    bytes = null;
  }
  return bytes;
}

async function attachmentCards(sourceId: string, input: SearchEvidenceInput): Promise<Cards> {
  const refs: AttachmentCardRef[] = [];
  let omitted = 0;
  let stale = 0;
  for (const candidate of filterAttachmentCards(
    input.cardIndex.get(sourceId) ?? [],
    input.predicates,
    input.request.metadata,
  )) {
    if (refs.length >= MAX_LINKED_CARDS) {
      omitted++;
      continue;
    }
    try {
      await verifyAttachmentCard(
        input.provider,
        candidate.ref,
        sourceId,
        input.resolveAttachmentLink!,
        input.current,
        input.authority.allows,
      );
      refs.push(candidate.ref);
    } catch {
      // Each rejected card is intentionally omitted; the source stays eligible.
      stale++;
    }
  }
  return { refs, omitted, stale };
}

function markdownHit(
  candidate: LexicalCandidate,
  bytes: Uint8Array,
  input: SearchEvidenceInput,
  rank: number,
): EvidenceHit {
  const { doc, block } = candidate;
  if (block.locator.locatorKind !== 'markdown') throw new StandaloneError('EVIDENCE_INCOMPLETE');
  const hit = assembleEvidenceHit({
    sourceId: doc.sourceId,
    sourceSha256: doc.sha256,
    originalExcerpt: markdownEvidenceExcerpt(bytes, block.locator, block.originalText),
    locator: block.locator,
    rank,
    indexGenerationId: input.generationId,
    score: candidate.score,
    headings: input.range ? [] : block.headings,
    wikiLinks: block.wikiLinks,
    properties: input.range ? [] : doc.properties,
  });
  if (input.range) {
    if (hit.sourceId !== input.range.sourceId || !containsLocator(input.range, block.locator))
      throw new StandaloneError('EVIDENCE_INCOMPLETE');
    verifySpan(hit, bytes);
  }
  return hit;
}

/** The engine invokes this synchronously after its final range/authority checks. */
export function finalizeEvidenceHits(hits: EvidenceHit[], retireNative: boolean): void {
  if (retireNative)
    for (let i = hits.length - 1; i >= 0; i--) if (hits[i]!.sourceFormat) hits.splice(i, 1);
  for (const [index, hit] of hits.entries()) {
    hit.rank = index + 1;
    hit.lexicalRank = index + 1;
  }
}

async function reauthenticateNativeSources(
  input: SearchEvidenceInput,
  hits: EvidenceHit[],
  nativeVerified: ReadonlySet<string>,
): Promise<number> {
  let stale = 0;
  for (const sourceId of nativeVerified) {
    const doc = input.documents.find((document) => document.sourceId === sourceId);
    if (!doc || doc.sourceType === 'markdown') continue;
    try {
      if (!input.current()) throw new StandaloneError('SOURCE_CHANGED');
      const bytes = await input.provider.read(sourceId);
      if (!input.current() || hash(bytes) !== doc.sha256)
        throw new StandaloneError('SOURCE_CHANGED');
      if (!input.current()) throw new StandaloneError('SOURCE_CHANGED');
    } catch {
      stale++;
      for (let i = hits.length - 1; i >= 0; i--)
        if (hits[i]!.sourceId === sourceId) hits.splice(i, 1);
    }
  }
  return stale;
}

async function reauthenticateCards(
  input: SearchEvidenceInput,
  hits: EvidenceHit[],
  cardRefs: ReadonlyMap<string, Cards>,
): Promise<number> {
  let stale = 0;
  for (const [sourceId, cards] of cardRefs) {
    const verified: AttachmentCardRef[] = [];
    for (const ref of cards.refs) {
      try {
        await verifyAttachmentCard(
          input.provider,
          ref,
          sourceId,
          input.resolveAttachmentLink!,
          input.current,
          input.authority.allows,
        );
        verified.push(ref);
      } catch {
        stale++;
      }
    }
    for (let i = hits.length - 1; i >= 0; i--) {
      const hit = hits[i]!;
      if (hit.sourceId !== sourceId) continue;
      if (input.cardFilter && !verified.length) hits.splice(i, 1);
      else hit.linkedCards = structuredClone(verified);
    }
  }
  return stale;
}

function nativeCandidateAdmitted(
  doc: LexicalCandidate['doc'],
  input: SearchEvidenceInput,
): doc is Exclude<LexicalCandidate['doc'], { sourceType: 'markdown' }> {
  return doc.sourceType !== 'markdown' && !!input.attachments && !input.range;
}

async function reauthenticateNativeEvidence(
  input: SearchEvidenceInput,
  hits: EvidenceHit[],
  nativeVerified: ReadonlySet<string>,
  cardRefs: ReadonlyMap<string, Cards>,
): Promise<number> {
  const stale = await reauthenticateNativeSources(input, hits, nativeVerified);
  return stale + (cardRefs.size ? await reauthenticateCards(input, hits, cardRefs) : 0);
}

/**
 * Project candidates only after live-byte, native extraction, and linked-card
 * checks. The caller separately makes the final publication decision.
 */
export async function collectVerifiedEvidence(
  input: SearchEvidenceInput,
): Promise<SearchEvidenceResult> {
  const freshness = new Map<string, Uint8Array | null>();
  const nativeVerified = new Set<string>();
  const cardRefs = new Map<string, Cards>();
  const hits: EvidenceHit[] = [];
  let stale = 0;
  for (const candidate of input.candidates) {
    let bytes = freshness.get(candidate.doc.sourceId);
    if (bytes === undefined) {
      bytes = await freshSource(candidate, input);
      input.requireCurrent();
      freshness.set(candidate.doc.sourceId, bytes);
      if (!bytes) stale++;
    }
    if (!bytes) continue;
    const { doc, block } = candidate;
    if (block.locator.locatorKind === 'markdown') {
      hits.push(markdownHit(candidate, bytes, input, hits.length + 1));
    } else {
      if (!nativeCandidateAdmitted(doc, input)) continue;
      if (!nativeVerified.has(doc.sourceId)) {
        try {
          await input.attachments!.verify(doc, bytes, input.authority);
        } catch {
          freshness.set(doc.sourceId, null);
          stale++;
          continue;
        }
        if (!input.current()) {
          freshness.set(doc.sourceId, null);
          stale++;
          continue;
        }
        nativeVerified.add(doc.sourceId);
      }
      let cards = cardRefs.get(doc.sourceId);
      if (!cards) {
        cards = await attachmentCards(doc.sourceId, input);
        stale += cards.stale;
        cardRefs.set(doc.sourceId, cards);
      }
      if (input.cardFilter && !cards.refs.length) continue;
      hits.push(
        assembleEvidenceHit({
          sourceId: doc.sourceId,
          sourceSha256: doc.sha256,
          originalExcerpt: block.originalText,
          locator: block.locator,
          rank: hits.length + 1,
          indexGenerationId: input.generationId,
          score: candidate.score,
          headings: block.headings,
          wikiLinks: [],
          properties: [],
          attachment: {
            status: doc.extractionStatus,
            format: doc.sourceType,
            linkedCards: cards.refs,
            linkedCardsOmitted: cards.omitted,
          },
        }),
      );
    }
    if (hits.length >= input.request.limit) break;
  }
  if (nativeVerified.size)
    stale += await reauthenticateNativeEvidence(input, hits, nativeVerified, cardRefs);
  return { hits, stale, nativeVerified: nativeVerified.size > 0 };
}
