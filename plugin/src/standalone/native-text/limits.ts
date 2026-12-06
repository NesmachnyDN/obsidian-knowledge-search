/** Candidate pilot bounds, not an operational capacity admission. */
export const MAX_SOURCE_BYTES = 65536;
export const MAX_FIELD_BYTES = 65536;
export const MAX_ROWS = 8192;
export const MAX_COLUMNS = 256;
export const MAX_BLOCKS = 32768;
export const MAX_EVIDENCE_BYTES = 8 * 1024 * 1024;

export type NativeTextItem = Readonly<{ text: string; ref: string; row: number }>;
export class InvalidNativeText extends Error {}
export function invalidNativeText(): never {
  throw new InvalidNativeText('malformed or out-of-bound native text');
}

export function checkedItems(items: Iterable<NativeTextItem>): NativeTextItem[] {
  const encoder = new TextEncoder();
  let bytes = 0;
  const result: NativeTextItem[] = [];
  for (const item of items) {
    const field = encoder.encode(item.text).length;
    bytes += field + encoder.encode(item.ref).length;
    if (result.length >= MAX_BLOCKS || field > MAX_FIELD_BYTES || bytes > MAX_EVIDENCE_BYTES)
      invalidNativeText();
    result.push(item);
  }
  return result;
}
