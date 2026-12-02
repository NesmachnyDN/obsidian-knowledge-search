import type { SearchRequest, SearchResponse, EvidenceHit } from '../standalone/contracts';
import { isRecord, StandaloneError } from '../standalone/contracts';
import type { SearchStatus } from './status';

/** Presentation limits only: never edit original evidence, locators or rank. */
export type AssistantOutput = { maxBytes: number; maxExcerptBytes: number };
export const ASSISTANT_OUTPUT = Object.freeze({ maxBytes: 131072, maxExcerptBytes: 4096 });
export function parseAssistantOutput(input: unknown): AssistantOutput {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['maxBytes', 'maxExcerptBytes'].includes(key)) ||
    typeof input.maxBytes !== 'number' ||
    !Number.isInteger(input.maxBytes) ||
    input.maxBytes < 4096 ||
    input.maxBytes > ASSISTANT_OUTPUT.maxBytes ||
    typeof input.maxExcerptBytes !== 'number' ||
    !Number.isInteger(input.maxExcerptBytes) ||
    input.maxExcerptBytes < 128 ||
    input.maxExcerptBytes > 65536
  )
    throw new StandaloneError('INVALID_REQUEST');
  return { maxBytes: input.maxBytes, maxExcerptBytes: input.maxExcerptBytes };
}
export type AssistantSearchResponse = {
  assistantVersion: 1;
  request: SearchRequest;
  effectiveScope: { policy: 'current-authorized-index-intersection'; generationId: string | null };
  index: Pick<
    SearchStatus,
    'status' | 'generationId' | 'busy' | 'enabled' | 'paused' | 'error' | 'attachmentCoverage'
  >;
  response: SearchResponse;
  output: AssistantOutput & {
    returnedHits: number;
    returnedSources: number;
    omittedHits: number;
    excerptOmissions: number;
    byteOmissions: number;
    limitReached: boolean;
    totalMatchesKnown: false;
  };
};
const bytes = (value: string): number => Buffer.byteLength(value, 'utf8');
const fitsExcerpt = (hit: EvidenceHit, limit: number): boolean =>
  bytes(hit.originalExcerpt) <= limit &&
  (hit.linkedCards ?? []).every((card) => bytes(card.originalExcerpt) <= limit);
export function assistantResponse(
  request: SearchRequest,
  response: SearchResponse,
  state: SearchStatus,
  bounds: AssistantOutput,
): AssistantSearchResponse {
  const { status, generationId, busy, enabled, paused, error, attachmentCoverage } = state;
  const result: AssistantSearchResponse = {
    assistantVersion: 1,
    request,
    effectiveScope: {
      policy: 'current-authorized-index-intersection',
      generationId: response.indexGenerationId,
    },
    index: {
      status,
      generationId,
      busy,
      enabled,
      paused,
      error,
      ...(generationId === response.indexGenerationId && attachmentCoverage
        ? { attachmentCoverage }
        : {}),
    },
    response: { ...response, hits: [] },
    output: {
      ...bounds,
      returnedHits: 0,
      returnedSources: 0,
      omittedHits: response.hits.length,
      excerptOmissions: 0,
      byteOmissions: response.hits.length,
      limitReached: response.hits.length >= request.limit,
      totalMatchesKnown: false,
    },
  };
  const encoded = (): number =>
    bytes(JSON.stringify({ apiVersion: 1, ok: true, value: result }) + '\n');
  if (encoded() > bounds.maxBytes) throw new StandaloneError('OUTPUT_LIMIT');
  const sources = new Set<string>();
  for (const hit of response.hits) {
    if (!fitsExcerpt(hit, bounds.maxExcerptBytes)) {
      result.output.excerptOmissions++;
      result.output.byteOmissions--;
      continue;
    }
    const previous = sources.has(hit.sourceId);
    result.response.hits.push(hit);
    sources.add(hit.sourceId);
    result.output.returnedHits++;
    result.output.returnedSources = sources.size;
    result.output.omittedHits--;
    result.output.byteOmissions--;
    if (encoded() > bounds.maxBytes) {
      result.response.hits.pop();
      if (!previous) sources.delete(hit.sourceId);
      result.output.returnedHits--;
      result.output.returnedSources = sources.size;
      result.output.omittedHits++;
      result.output.byteOmissions++;
    }
  }
  if (encoded() > bounds.maxBytes) throw new StandaloneError('OUTPUT_LIMIT');
  return result;
}
