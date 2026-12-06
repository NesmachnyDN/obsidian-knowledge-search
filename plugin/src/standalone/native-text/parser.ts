/** Pure worker-compatible candidate, intentionally not selected by the host. */
import {
  formatForProfile,
  textProfileEncoding,
  type TextEncodingProfile,
} from '../document-formats';
import { decodeNativeText } from './decoder';
import { csvCells } from './csv';
import { txtLines } from './txt';
import { InvalidNativeText, invalidNativeText, type NativeTextItem } from './limits';

export type NativeTextResult = Readonly<{
  status: 'ok' | 'partial' | 'empty' | 'failed';
  items: NativeTextItem[];
  diagnostics: string[];
}>;

export function parseNativeText(raw: Uint8Array, profile: TextEncodingProfile): NativeTextResult {
  try {
    const encoding = textProfileEncoding(profile);
    const format = formatForProfile(profile);
    if (!encoding || (format !== 'txt' && format !== 'csv')) return invalidNativeText();
    const text = decodeNativeText(raw, format, encoding);
    const partial = format === 'txt' && text.includes('\f');
    const items = format === 'txt' ? txtLines(text) : csvCells(text);
    return {
      status: partial ? 'partial' : items.length ? 'ok' : 'empty',
      items,
      diagnostics: partial ? ['form-feed-page-break'] : [],
    };
  } catch (error) {
    if (!(error instanceof InvalidNativeText)) throw error;
    return { status: 'failed', items: [], diagnostics: [] };
  }
}
