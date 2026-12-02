import {
  BOUNDS,
  StandaloneError,
  matches,
  type LexicalBlock,
  type SearchRequest,
  type SourceVersion,
} from './contracts';
import { terms } from './markdown';
import { metadataAnchor } from './metadata';
import {
  segmentedAttachment,
  type MixedDocument,
  type SegmentedAttachmentSource,
} from './segmented-generation';
import { containsLocator } from './selection-range';

export type LexicalQuery = {
  metadataOnly: boolean;
  literal: boolean;
  needle: string;
  tokens: string[];
  mandatoryIds: string[];
};

export type LexicalCandidate = {
  doc: SourceVersion | MixedDocument;
  block: LexicalBlock;
  score: number;
};

type CandidateInput = {
  documents: readonly (SourceVersion | MixedDocument)[];
  request: SearchRequest;
  query: LexicalQuery;
  attachmentsEnabled: boolean;
  attachmentAdmitted: (sourceId: string) => boolean;
};

/** Prepare only the deterministic lexical interpretation of a validated request. */
export function prepareLexicalQuery(request: SearchRequest): LexicalQuery {
  const metadataOnly = request.query === '';
  const literal = request.matchMode === 'literal';
  const tokens = literal || metadataOnly ? [] : [...new Set(terms(request.query))];
  if (tokens.length > BOUNDS.termsPerQuery) throw new StandaloneError('QUERY_INVALID');
  return {
    metadataOnly,
    literal,
    needle: literal ? request.query.toLowerCase() : '',
    tokens,
    mandatoryIds:
      literal || metadataOnly
        ? []
        : (request.query.toLowerCase().match(/[\p{L}\p{N}]+(?:[._/-][\p{L}\p{N}]+)+/gu) ?? []),
  };
}

function scoreBlock(
  block: LexicalBlock,
  query: LexicalQuery,
  selectedRange: boolean,
): number | null {
  if (query.literal) {
    if (block.kind === 'property' || block.kind === 'blank') return null;
    const text = block.originalText.toLowerCase();
    const start = text.indexOf(query.needle);
    if (start < 0) return null;
    let occurrences = 0;
    for (
      let offset = start;
      offset >= 0 && occurrences < 16;
      offset = text.indexOf(query.needle, offset + query.needle.length)
    )
      occurrences++;
    return 5 + occurrences;
  }
  // Selected-range ranking must not use heading context outside that range.
  const rankedTerms = selectedRange && block.terms.length ? terms(block.originalText) : block.terms;
  if (!rankedTerms.length || query.mandatoryIds.some((id) => !rankedTerms.includes(id)))
    return null;
  const matched = query.tokens.filter((term) => rankedTerms.includes(term));
  if (!matched.length) return null;
  return (
    matched.reduce(
      (sum, term) => sum + (term.includes('-') || term.includes('/') || term.includes('.') ? 8 : 2),
      0,
    ) +
    matched.length / query.tokens.length
  );
}

function documentAdmitted(
  doc: SourceVersion | MixedDocument,
  request: SearchRequest,
  query: LexicalQuery,
  scope: ReadonlySet<string> | null,
  formats: ReadonlySet<string> | null,
  attachmentAdmitted: (sourceId: string) => boolean,
): boolean {
  const folderMatches =
    !request.folders || request.folders.some((folder) => doc.sourceId.startsWith(folder + '/'));
  if ((!scope || scope.has(doc.sourceId)) === false || !folderMatches) return false;
  if (formats && !formats.has(doc.sourceType)) return false;
  if (request.range && doc.sourceId !== request.range.sourceId) return false;
  if (doc.extractionStatus !== 'ok' && doc.extractionStatus !== 'partial') return false;
  return doc.sourceType === 'markdown'
    ? matches(doc.properties, request.predicates ?? [])
    : !query.metadataOnly && attachmentAdmitted(doc.sourceId);
}

function appendDocumentCandidates(
  candidates: LexicalCandidate[],
  doc: Exclude<SourceVersion | MixedDocument, SegmentedAttachmentSource>,
  request: SearchRequest,
  query: LexicalQuery,
  attachmentsEnabled: boolean,
): void {
  const predicates = request.predicates ?? [];
  const metadataEvidence =
    request.metadata || query.metadataOnly
      ? metadataAnchor(doc, request.metadata, predicates)
      : null;
  if (
    doc.sourceType === 'markdown' &&
    (request.metadata || query.metadataOnly) &&
    !metadataEvidence
  )
    return;
  if (query.metadataOnly) {
    candidates.push({ doc, block: metadataEvidence!, score: 1 });
    return;
  }
  for (const block of doc.blocks) {
    if (request.range && !containsLocator(request.range, block.locator)) continue;
    const score = scoreBlock(block, query, !!request.range);
    if (score === null) continue;
    candidates.push({ doc, block, score });
    if (candidates.length > (attachmentsEnabled ? BOUNDS.practicalBlocks : BOUNDS.markdownBlocks))
      throw new StandaloneError('INDEX_LIMIT');
  }
}

/**
 * Admit and rank only immutable generation records. Native attachment/card
 * authority and all asynchronous source verification remain with the engine.
 */
export function collectLexicalCandidates({
  documents,
  request,
  query,
  attachmentsEnabled,
  attachmentAdmitted,
}: CandidateInput): { candidates: LexicalCandidate[]; segmented: SegmentedAttachmentSource[] } {
  const scope = request.scope ? new Set(request.scope) : null;
  const formats = request.formats ? new Set(request.formats) : null;
  const candidates: LexicalCandidate[] = [];
  const segmented: SegmentedAttachmentSource[] = [];
  for (const doc of documents) {
    if (!documentAdmitted(doc, request, query, scope, formats, attachmentAdmitted)) continue;
    if (segmentedAttachment(doc)) {
      segmented.push(doc);
      continue;
    }
    appendDocumentCandidates(candidates, doc, request, query, attachmentsEnabled);
  }
  return { candidates, segmented };
}

/** Keep native and segmented candidates in one deterministic lexical order. */
export function orderLexicalCandidates(candidates: LexicalCandidate[]): void {
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      (a.doc.sourceId < b.doc.sourceId ? -1 : a.doc.sourceId > b.doc.sourceId ? 1 : 0) ||
      a.block.order - b.block.order,
  );
}
