import type { TextEncoding, TextFormat } from '../document-formats';
import { invalidNativeText, MAX_SOURCE_BYTES } from './limits';

function cp1251Bytes(raw: Uint8Array): void {
  if (raw.includes(0x98) || (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf))
    invalidNativeText();
}

function checkControls(text: string, format: TextFormat): void {
  const controls = format === 'txt' ? '\t\r\n\f' : '\t\r\n';
  for (const char of text) {
    if (char.charCodeAt(0) < 32 && !controls.includes(char)) invalidNativeText();
  }
}

/** No legacy guess, replacement or fallback. Explicit Windows-1251 excludes
 * byte 0x98, undefined in the Python reference codec but mapped by WHATWG. */
export function decodeNativeText(
  raw: Uint8Array,
  format: TextFormat,
  encoding: TextEncoding,
): string {
  if (raw.byteLength > MAX_SOURCE_BYTES) invalidNativeText();
  if (encoding !== 'utf8' && encoding !== 'cp1251') invalidNativeText();
  if (encoding === 'cp1251') cp1251Bytes(raw);
  let text: string;
  try {
    text = new TextDecoder(encoding === 'utf8' ? 'utf-8' : 'windows-1251', {
      fatal: true,
    }).decode(raw);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return invalidNativeText();
  }
  checkControls(text, format);
  return text;
}
