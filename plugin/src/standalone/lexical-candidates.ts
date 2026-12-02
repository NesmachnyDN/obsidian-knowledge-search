import {
  BOUNDS,
  StandaloneError,
  matches,
  type LexicalBlock,
  type OriginalRange,
  type SearchRequest,
  type Predicate,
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

type LexicalSelection = {
  scope: ReadonlySet<string> | null;
  formats: ReadonlySet<string> | null;
  folderAllows: (path: string) => boolean;
  predicates: Predicate[];
};

/** Capture the same request selection for candidate and linked-card admission. */
export function prepareLexicalSelection(request: SearchRequest): LexicalSelection {
  return {
    scope: request.scope ? new Set(request.scope) : null,
    formats: request.formats ? new Set(request.formats) : null,
    folderAllows: (path) =>
      !request.folders || request.folders.some((folder) => path.startsWith(folder + '/')),
    predicates: request.predicates ?? [],
  };
}

type CandidateInput = {
  documents: readonly (SourceVersion | MixedDocument)[];
  metadata: SearchRequest['metadata'];
  range: Readonly<OriginalRange> | undefined;
  query: LexicalQuery;
  selection: LexicalSelection;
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
  { range, query, selection, attachmentAdmitted }: CandidateInput,
): boolean {
  const { scope, formats, folderAllows, predicates } = selection;
  if ((scope && !scope.has(doc.sourceId)) || !folderAllows(doc.sourceId)) return false;
  if (formats && !formats.has(doc.sourceType)) return false;
  if (doc.sourceType === 'markdown') {
    if (!matches(doc.properties, predicates)) return false;
  } else if (query.metadataOnly || !attachmentAdmitted(doc.sourceId)) {
    return false;
  }
  if (range && doc.sourceId !== range.sourceId) return false;
  return doc.extractionStatus === 'ok' || doc.extractionStatus === 'partial';
}

function appendDocumentCandidates(
  candidates: LexicalCandidate[],
  doc: Exclude<SourceVersion | MixedDocument, SegmentedAttachmentSource>,
  { metadata, range, query, selection, attachmentsEnabled }: CandidateInput,
): void {
  const metadataEvidence =
    metadata || query.metadataOnly ? metadataAnchor(doc, metadata, selection.predicates) : null;
  // Empty text is never a wildcard: only a real, matched metadata line is evidence.
  if (query.metadataOnly) {
    if (metadataEvidence) candidates.push({ doc, block: metadataEvidence, score: 1 });
    return;
  }
  if (doc.sourceType === 'markdown' && metadata && !metadataEvidence) return;
  for (const block of doc.blocks) {
    if (range && !containsLocator(range, block.locator)) continue;
    const score = scoreBlock(block, query, !!range);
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
export function collectLexicalCandidates(input: CandidateInput): {
  candidates: LexicalCandidate[];
  segmented: SegmentedAttachmentSource[];
} {
  const candidates: LexicalCandidate[] = [];
  const segmented: SegmentedAttachmentSource[] = [];
  for (const doc of input.documents) {
    if (!documentAdmitted(doc, input)) continue;
    if (segmentedAttachment(doc)) {
      segmented.push(doc);
      continue;
    }
    appendDocumentCandidates(candidates, doc, input);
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
