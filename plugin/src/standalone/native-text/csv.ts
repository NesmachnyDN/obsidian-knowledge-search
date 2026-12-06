/** Existing measured finite-state CSV parser, operating on admitted decoded text. */
import {
  MAX_FIELD_BYTES,
  MAX_ROWS,
  MAX_COLUMNS,
  InvalidNativeText,
  invalidNativeText,
  checkedItems,
  type NativeTextItem,
} from './limits';

type State = 'start' | 'plain' | 'quoted' | 'after';
type Rows = string[][];
const encoder = new TextEncoder();
class RowParser {
  readonly rows: Rows = [];
  private row: string[] = [];
  private field = '';
  private state: State = 'start';

  private finishField(): void {
    if (this.row.length >= MAX_COLUMNS || encoder.encode(this.field).length > MAX_FIELD_BYTES)
      invalidNativeText();
    this.row.push(this.field);
    this.field = '';
    this.state = 'start';
  }
  finishRow(): void {
    if (this.state !== 'start' || this.row.length || this.field) this.finishField();
    if (this.rows.length >= MAX_ROWS) invalidNativeText();
    this.rows.push(this.row);
    this.row = [];
  }
  consume(ch: string, separator: string): void {
    if (this.state === 'quoted') {
      if (ch === '"') this.state = 'after';
      else this.field += ch;
      return;
    }
    if (this.state === 'after' && ch === '"') {
      this.field += '"';
      this.state = 'quoted';
    } else if (ch === separator) {
      this.finishField();
    } else if (this.state === 'after') {
      invalidNativeText();
    } else if (this.state === 'start' && ch === '"') {
      this.state = 'quoted';
    } else {
      this.field += ch;
      this.state = 'plain';
    }
  }
  get quoted(): boolean {
    return this.state === 'quoted';
  }
  finish(): Rows {
    if (this.quoted) invalidNativeText();
    if (this.state !== 'start' || this.row.length || this.field) this.finishRow();
    return this.rows;
  }
}
function parseRows(text: string, separator: string): Rows {
  const parser = new RowParser();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!parser.quoted && (ch === '\r' || ch === '\n')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      parser.finishRow();
    } else parser.consume(ch, separator);
  }
  return parser.finish();
}
function chooseDialect(text: string): Rows {
  const candidates: { width: number; rows: Rows }[] = [];
  let sawMulti = false;
  let allParsed = true;
  for (const separator of [',', ';', '\t']) {
    try {
      const rows = parseRows(text, separator);
      const widths = [...new Set(rows.filter((r) => r.length).map((r) => r.length))];
      sawMulti ||= widths.some((width) => width > 1);
      if (widths.length <= 1) candidates.push({ width: widths[0] ?? 0, rows });
    } catch (error) {
      if (!(error instanceof InvalidNativeText)) throw error;
      allParsed = false;
    }
  }
  const multi = candidates.filter((candidate) => candidate.width > 1);
  if (multi.length === 1) return multi[0]!.rows;
  const first = candidates[0];
  if (
    !multi.length &&
    !sawMulti &&
    allParsed &&
    first &&
    candidates.every((c) => JSON.stringify(c.rows) === JSON.stringify(first.rows))
  )
    return first.rows;
  return invalidNativeText();
}

function* rowItems(rows: Rows): Iterable<NativeTextItem> {
  for (const [r, row] of rows.entries()) {
    for (const [c, text] of row.entries()) {
      if (text) yield { text, ref: `row:${r + 1}:col:${c + 1}`, row: r + 1 };
    }
  }
}
export function csvCells(text: string): NativeTextItem[] {
  return checkedItems(rowItems(chooseDialect(text)));
}
