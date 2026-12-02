import type { LexicalBlock } from './contracts';

/** Shared lexical ranking for in-memory blocks and persisted postings. */
export function literalScore(
  block: Pick<LexicalBlock, 'kind' | 'originalText'>,
  needle: string,
): number | null {
  if (block.kind === 'property' || block.kind === 'blank') return null;
  const text = block.originalText.toLowerCase();
  const start = text.indexOf(needle);
  if (start < 0) return null;
  let occurrences = 0;
  for (
    let offset = start;
    offset >= 0 && occurrences < 16;
    offset = text.indexOf(needle, offset + needle.length)
  )
    occurrences++;
  return 5 + occurrences;
}

export function matchedTermScore(matched: readonly string[], tokenCount: number): number {
  return (
    matched.reduce(
      (sum, term) => sum + (term.includes('-') || term.includes('/') || term.includes('.') ? 8 : 2),
      0,
    ) +
    matched.length / tokenCount
  );
}
