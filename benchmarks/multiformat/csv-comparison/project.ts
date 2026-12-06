/** Actual candidate cells -> existing v5 comparison envelope; not an admitted runtime. */
import { canonical, sha, type IngestBlock } from '../../../plugin/src/advanced/protocol';
import type { ExtractionReply } from '../../../plugin/src/advanced/extraction-protocol';
import { csvCandidate } from './candidate';
import type { NativeTextItem } from '../../../plugin/src/standalone/native-text/limits';
import type { NativeTextResult } from '../../../plugin/src/standalone/native-text/parser';
import {
  formatForProfile,
  type ExtractionProfile,
} from '../../../plugin/src/standalone/document-formats';

export const PROFILE = 'oks-csv-native-v1';
export type ProbeInput = {
  sourceId: string;
  scopeId: string;
  requestId: string;
  raw: Uint8Array;
  digest: string;
};
function projectItem(
  input: ProbeInput,
  item: NativeTextItem,
  order: number,
  profile: ExtractionProfile,
  kind: 'cell' | 'line',
): IngestBlock {
  return {
    sourceId: input.sourceId,
    sourceSha256: input.digest,
    blockId: sha(canonical([input.digest, profile, order, kind, item.text])),
    order,
    kind,
    originalText: item.text,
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
      nativeItemRef: item.ref,
      nativeRepresentation: 'native-text',
      contentLayer: 'body',
      locations: [],
      table: null,
      row: item.row,
      diagnostics: [],
    },
  };
}

export function projectTextCandidate(
  input: ProbeInput,
  profile: ExtractionProfile,
  result: NativeTextResult,
): ExtractionReply {
  if (sha(input.raw) !== input.digest) throw new Error('probe source digest mismatch');
  const format = formatForProfile(profile);
  if (format !== 'csv' && format !== 'txt') throw new Error('probe format mismatch');
  const kind = format === 'csv' ? 'cell' : 'line';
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
            sourceType: format,
            scopeId: input.scopeId,
            profileId: profile,
            extractionStatus: result.status,
            properties: [],
            wikiLinks: [],
            diagnostics: result.diagnostics,
            pageCount: null,
            blocks: result.items.map((item, order) =>
              projectItem(input, item, order, profile, kind),
            ),
          },
  };
}

export function projectCandidate(input: ProbeInput): ExtractionReply {
  const { status, cells } = csvCandidate(input.raw);
  return projectTextCandidate(input, PROFILE, { status, items: cells, diagnostics: [] });
}
