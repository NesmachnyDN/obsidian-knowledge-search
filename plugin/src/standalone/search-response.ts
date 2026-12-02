import { PROTOCOL, type EvidenceHit, type SearchRequest, type SearchResponse } from './contracts';
import type { EngineState } from './engine-contracts';

/** Presentation of one pinned lexical generation. No authority or source access. */
export function projectLexicalResponse(
  req: SearchRequest,
  status: SearchResponse['status'],
  error: string | null,
  hits: EvidenceHit[],
  stale: number,
  snapshot: { generationId: string } | null,
): SearchResponse {
  return {
    protocolVersion: PROTOCOL,
    requestId: req.requestId,
    requestedMode: req.requestedMode,
    executedMode: status === 'failed' ? 'none' : 'lexical',
    status,
    error,
    indexGenerationId: snapshot?.generationId ?? null,
    hits,
    capabilityReadiness: {
      lexical: !snapshot
        ? 'unavailable'
        : status === 'ok'
          ? 'ready'
          : status === 'failed'
            ? 'failed'
            : 'degraded',
      dense: 'unavailable',
    },
    staleSourceCount: stale,
  };
}

/** Compare the complete observed source inventory with the pinned projection. */
export function searchInventoryDrift(
  documents: readonly { sourceId: string }[],
  unavailableAttachments: Iterable<string>,
  paths: readonly string[],
  hints: readonly string[],
  previousHints: readonly string[] | null,
): boolean {
  const indexedPaths = [...documents.map((doc) => doc.sourceId), ...unavailableAttachments].sort();
  return (
    previousHints === null ||
    paths.length !== indexedPaths.length ||
    paths.some((path, i) => path !== indexedPaths[i]) ||
    hints.length !== previousHints.length ||
    hints.some((hint, i) => hint !== previousHints[i])
  );
}

type Completion = Pick<SearchResponse, 'status' | 'error'>;
/** Interpret already evaluated freshness facts. The engine still owns all fences. */
export function lexicalCompletion(input: {
  unavailableFormats: boolean | undefined;
  drift: boolean;
  due: boolean;
  switched: boolean;
  status: EngineState['status'];
  busy: boolean;
  stale: number;
  error: string | null;
}): Completion {
  if (input.unavailableFormats) return { status: 'degraded', error: 'CAPABILITY_UNAVAILABLE' };
  if (input.drift || input.due || input.switched)
    return { status: 'degraded', error: 'RECONCILING' };
  if (input.status !== 'ready' || input.busy || input.stale > 0)
    return {
      status: 'degraded',
      error: input.error ?? (input.stale ? 'SOURCE_STALE' : 'RECONCILING'),
    };
  return { status: 'ok', error: null };
}
