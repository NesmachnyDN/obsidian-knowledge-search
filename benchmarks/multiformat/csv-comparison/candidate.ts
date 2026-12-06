/** Historical UTF-8 comparison wrapper; existing semantic and wire identity unchanged. */
import { decodeNativeText } from '../../../plugin/src/standalone/native-text/decoder';
import { csvCells } from '../../../plugin/src/standalone/native-text/csv';
import {
  InvalidNativeText,
  type NativeTextItem,
} from '../../../plugin/src/standalone/native-text/limits';

export type CsvCell = NativeTextItem;
export function csvCandidate(raw: Uint8Array): {
  status: 'ok' | 'empty' | 'failed';
  cells: CsvCell[];
} {
  try {
    const cells = csvCells(decodeNativeText(raw, 'csv', 'utf8'));
    return { status: cells.length ? 'ok' : 'empty', cells };
  } catch (error) {
    if (!(error instanceof InvalidNativeText)) throw error;
    return { status: 'failed', cells: [] };
  }
}
