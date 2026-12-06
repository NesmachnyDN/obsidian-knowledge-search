import {
  checkedItems,
  invalidNativeText,
  MAX_FIELD_BYTES,
  MAX_ROWS,
  type NativeTextItem,
} from './limits';

const encoder = new TextEncoder();
function scalarBytes(char: string): number {
  const cp = char.codePointAt(0)!;
  return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
}

/** Greedy UTF-8 chunks with whole Unicode scalars, never split surrogate pairs. */
function chunks(text: string): string[] {
  if (encoder.encode(text).length <= MAX_FIELD_BYTES) return [text];
  const result: string[] = [];
  let start = 0;
  let end = 0;
  let bytes = 0;
  for (const char of text) {
    const size = scalarBytes(char);
    if (bytes + size > MAX_FIELD_BYTES) {
      result.push(text.slice(start, end));
      start = end;
      bytes = 0;
    }
    end += char.length;
    bytes += size;
  }
  result.push(text.slice(start));
  return result;
}

function lineItems(line: string, row: number): NativeTextItem[] {
  const segments = line.split('\f');
  return segments.flatMap((segment, i) => {
    if (!segment) return [];
    const ref = `line:${row}` + (segments.length > 1 ? `/page-segment:${i + 1}` : '');
    const pieces = chunks(segment);
    return pieces.map((text, j) => ({
      text,
      ref: ref + (pieces.length > 1 ? `/chunk:${j + 1}` : ''),
      row,
    }));
  });
}
function* physicalItems(lines: string[]): Iterable<NativeTextItem> {
  for (const [i, line] of lines.entries()) yield* lineItems(line, i + 1);
}
export function txtLines(text: string): NativeTextItem[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > MAX_ROWS) invalidNativeText();
  return checkedItems(physicalItems(lines));
}
