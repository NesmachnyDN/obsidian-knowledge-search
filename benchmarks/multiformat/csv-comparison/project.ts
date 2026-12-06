/** Actual candidate cells -> existing v5 comparison envelope; not an admitted runtime. */
import { canonical, sha, type IngestBlock } from '../../../plugin/src/advanced/protocol';
import type { ExtractionReply } from '../../../plugin/src/advanced/extraction-protocol';
import { csvCandidate, type CsvCell } from './candidate';

export const PROFILE = 'oks-csv-native-v1';
export type ProbeInput = {
  sourceId: string;
  scopeId: string;
  requestId: string;
  raw: Uint8Array;
  digest: string;
};
function projectCell(input: ProbeInput, cell: CsvCell, order: number): IngestBlock {
  return {
    sourceId: input.sourceId,
    sourceSha256: input.digest,
    blockId: sha(canonical([input.digest, PROFILE, order, 'cell', cell.text])),
    order,
    kind: 'cell',
    originalText: cell.text,
    headings: [],
    wikiLinks: [],
    clause: null,
    textNature: 'verbatim',
    cells: [],
    locator: {
      locatorKind: 'native',
      sourceVersion: input.digest,
      blockOrder: order,
      byteStart: null,
      byteEnd: null,
      charStart: null,
      charEnd: null,
      lineStart: null,
      lineEnd: null,
      nativeItemRef: cell.ref,
      nativeRepresentation: 'native-text',
      contentLayer: 'body',
      locations: [],
      table: null,
      row: cell.row,
      diagnostics: [],
    },
  };
}

export function projectCandidate(input: ProbeInput): ExtractionReply {
  if (sha(input.raw) !== input.digest) throw new Error('probe source digest mismatch');
  const result = csvCandidate(input.raw);
  return {
    protocolVersion: 5,
    requestId: input.requestId,
    operation: 'extract',
    status: result.status,
    error: result.status === 'failed' ? 'EXTRACTION_FAILED' : null,
    source:
      result.status === 'failed'
        ? null
        : {
            sourceId: input.sourceId,
            vaultRelativePath: input.sourceId,
            sha256: input.digest,
            sourceType: 'csv',
            scopeId: input.scopeId,
            profileId: PROFILE,
            extractionStatus: result.status,
            properties: [],
            wikiLinks: [],
            diagnostics: [],
            pageCount: null,
            blocks: result.cells.map((cell, order) => projectCell(input, cell, order)),
          },
  };
}
