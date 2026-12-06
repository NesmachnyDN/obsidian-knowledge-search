/** Synthetic UTF-8 comparison only; never imported by the plugin. */
const MAX_BYTES = 65536;
const MAX_ROWS = 8192;
const MAX_COLUMNS = 256;
const MAX_BLOCKS = 32768;
const MAX_EVIDENCE_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();
class InvalidCsv extends Error {}
function invalid(): never {
  throw new InvalidCsv('malformed or out-of-bound CSV');
}

type State = 'start' | 'plain' | 'quoted' | 'after';
type Rows = string[][];
class RowParser {
  readonly rows: Rows = [];
  private row: string[] = [];
  private field = '';
  private state: State = 'start';

  private finishField(): void {
    if (this.row.length >= MAX_COLUMNS || encoder.encode(this.field).length > MAX_BYTES) invalid();
    this.row.push(this.field);
    this.field = '';
    this.state = 'start';
  }
  finishRow(): void {
    if (this.state !== 'start' || this.row.length || this.field) this.finishField();
    if (this.rows.length >= MAX_ROWS) invalid();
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
      invalid();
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
    if (this.quoted) invalid();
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
      if (!(error instanceof InvalidCsv)) throw error;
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
  return invalid();
}

export type CsvCell = { text: string; ref: string; row: number };
function cells(rows: Rows): CsvCell[] {
  const result: CsvCell[] = [];
  let bytes = 0;
  for (const [r, row] of rows.entries()) {
    for (const [c, text] of row.entries()) {
      if (!text) continue;
      const ref = `row:${r + 1}:col:${c + 1}`;
      bytes += encoder.encode(text).length + encoder.encode(ref).length;
      if (result.length >= MAX_BLOCKS || bytes > MAX_EVIDENCE_BYTES) invalid();
      result.push({ text, ref, row: r + 1 });
    }
  }
  return result;
}
function decodeUtf8(raw: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return invalid();
  }
}

export function csvCandidate(raw: Uint8Array): {
  status: 'ok' | 'empty' | 'failed';
  cells: CsvCell[];
} {
  try {
    if (raw.byteLength > MAX_BYTES) invalid();
    const text = decodeUtf8(raw);
    if ([...text].some((char) => char.charCodeAt(0) < 32 && !'\t\r\n'.includes(char))) invalid();
    const result = cells(chooseDialect(text));
    return { status: result.length ? 'ok' : 'empty', cells: result };
  } catch (error) {
    if (!(error instanceof InvalidCsv)) throw error;
    return { status: 'failed', cells: [] };
  }
}
