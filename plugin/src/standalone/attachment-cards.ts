/** A related card is an independently authorized, source-authored navigation
 * reference, never inherited attachment metadata or AI disclosure authority. */
import {
  BOUNDS,
  hash,
  validDocumentPath,
  validPath,
  matches,
  type MarkdownSourceVersion,
  type SourceLocator,
  type Predicate,
  type SearchMetadata,
  type TypedProperty,
} from './contracts';
import { metadataAnchor } from './metadata';
import type { AttachmentFormat } from './document-formats';
import type { SourceProvider } from './source';
import { verifySpan } from './evidence-verification';

export type AttachmentLinkResolver = (
  cardPath: string,
  target: string,
  line: number,
  original: string,
) => string | null;
export type AttachmentCardRef = {
  sourceId: string;
  sourceSha256: string;
  originalExcerpt: string;
  locator: SourceLocator;
  properties: TypedProperty[];
};
export const MAX_LINKED_CARDS = 8;
export type AttachmentCardCandidate = {
  card: MarkdownSourceVersion;
  ref: AttachmentCardRef;
  target: string;
};
type CardCatalogDocument =
  MarkdownSourceVersion | Readonly<{ sourceType: AttachmentFormat; sourceId: string }>;
const LINK = /^ {0,3}!?\[\[([^\[\]#|\r\n]+)(?:\|[^\[\]#|\r\n]+)?\]\][ \t]*$/u;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
function linkTarget(line: string): string | null {
  const match = LINK.exec(line);
  const target = match?.[1];
  return target && validDocumentPath(target) && !validPath(target) ? target : null;
}
export function collectAttachmentCards(
  docs: readonly CardCatalogDocument[],
  resolve: AttachmentLinkResolver,
  allowed: (path: string) => boolean,
  scope: ReadonlySet<string> | null,
): Map<string, AttachmentCardCandidate[]> {
  const attachments = new Set(
    docs.filter((doc) => doc.sourceType !== 'markdown').map((doc) => doc.sourceId),
  );
  const result = new Map<string, AttachmentCardCandidate[]>();
  let total = 0;
  for (const card of docs) {
    if (
      card.sourceType !== 'markdown' ||
      !['ok', 'partial'].includes(card.extractionStatus) ||
      !allowed(card.sourceId) ||
      (scope && !scope.has(card.sourceId))
    )
      continue;
    // Do not infer standalone links inside unsupported multiline markup.
    if (
      card.blocks.some((block) =>
        /%%|<!--|--!?>|<\/?(?:script|style|pre)\b/i.test(block.originalText),
      ) ||
      card.diagnostics.includes('unterminated-front-matter')
    )
      continue;
    let fence: string | null = null;
    const seen = new Set<string>();
    for (const block of card.blocks) {
      if (block.kind === 'property') continue;
      const marker = FENCE.exec(block.originalText);
      if (fence !== null) {
        if (
          marker &&
          marker[1]![0] === fence[0] &&
          marker[1]!.length >= fence.length &&
          !marker[2]!.trim()
        )
          fence = null;
        continue;
      }
      if (marker) {
        fence = marker[1]!;
        continue;
      }
      const target = linkTarget(block.originalText);
      if (!target) continue;
      const path = resolve(card.sourceId, target, block.locator.lineStart, block.originalText);
      if (
        !path ||
        !attachments.has(path) ||
        seen.has(path) ||
        !allowed(path) ||
        (scope && !scope.has(path))
      )
        continue;
      if (++total > BOUNDS.practicalBlocks) throw Error('attachment card limit');
      seen.add(path);
      const ref: AttachmentCardRef = {
        sourceId: card.sourceId,
        sourceSha256: card.sha256,
        originalExcerpt: block.originalText,
        locator: { ...block.locator },
        properties: structuredClone(card.properties),
      };
      const refs = result.get(path) ?? [];
      refs.push({ card, ref, target });
      result.set(path, refs);
    }
  }
  return result;
}
export function filterAttachmentCards(
  candidates: readonly AttachmentCardCandidate[],
  predicates: Predicate[],
  metadata: SearchMetadata | undefined,
): AttachmentCardCandidate[] {
  return candidates.filter(
    ({ card }) =>
      matches(card.properties, predicates) &&
      (!metadata || metadataAnchor(card, metadata, predicates) !== null),
  );
}
export async function verifyAttachmentCard(
  provider: SourceProvider,
  ref: AttachmentCardRef,
  attachment: string,
  resolve: AttachmentLinkResolver,
  current: () => boolean,
  allowed: (path: string) => boolean,
): Promise<void> {
  const reject = (): never => {
    throw Error('attachment card stale');
  };
  const check = () => {
    if (!current() || !allowed(ref.sourceId) || !allowed(attachment) || !current()) reject();
  };
  check();
  const raw = await provider.read(ref.sourceId);
  check();
  if (hash(raw) !== ref.sourceSha256) reject();
  verifySpan(
    {
      sourceId: ref.sourceId,
      sourceSha256: ref.sourceSha256,
      originalExcerpt: ref.originalExcerpt,
      sourceLocators: [ref.locator],
      rank: 1,
      lexicalRank: 1,
      retrievalMode: 'lexical',
      indexGenerationId: '',
      score: 0,
      headings: [],
      wikiLinks: [],
      properties: [],
    },
    raw,
  );
  const target = linkTarget(ref.originalExcerpt);
  if (
    !target ||
    resolve(ref.sourceId, target, ref.locator.lineStart, ref.originalExcerpt) !== attachment
  )
    reject();
  check();
}
