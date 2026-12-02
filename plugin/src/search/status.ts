import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { GeneratedEvidenceClaim } from '../ai/generation-evidence';
import type { RerankedHit } from '../ai/rerank-evidence';
import type { AiOperationStatus, ProviderFailureCode } from '../ai/contracts';
import type { SearchResponse } from '../standalone/contracts';
import type { EngineState, AttachmentCoverage } from '../standalone/engine';
import { isDigest } from '../standalone/contracts';

// Allowlist, never echo Error.message, arbitrary paths, or backend/document data.
const CODES = new Set([
  'INITIALIZATION_FAILED',
  'SETTINGS_INVALID',
  'UNSUPPORTED_FILESYSTEM',
  'IO_FAILURE',
  'ATTACHMENT_UNAVAILABLE',
  'INDEX_UNAVAILABLE',
  'INDEX_INCOMPATIBLE',
  'INDEX_CORRUPT',
  'INDEX_LIMIT',
  'INDEX_PUBLICATION_UNCERTAIN',
  'INDEX_DURABILITY_UNCERTAIN',
  'INDEX_GC_FAILED',
  'INDEX_IO_ERROR',
  'CACHE_PATH_INVALID',
  'CACHE_PATH_REJECTED',
  'CACHE_IDENTITY_INVALID',
  'VAULT_IDENTITY_CHANGED',
  'SOURCE_REJECTED',
  'SOURCE_CHANGED',
  'SOURCE_LIMIT',
  'SOURCE_STALE',
  'PARSER_FAILURE',
  'PARSER_CLOSED',
  'PARSER_TIMEOUT',
  'PARSER_PROTOCOL_ERROR',
  'PARSER_UNAVAILABLE',
  'PARSER_ASSET_INVALID',
  'PARSER_BUSY',
  'PROPERTY_INCOMPATIBLE',
  'RECONCILING',
  'COMMIT_FINALIZING',
  'CANCELLED',
  'CANCEL_DEFERRED',
  'LIFECYCLE_INVALID',
  'INVALID_REQUEST',
  'OUTPUT_LIMIT',
  'SCOPE_INVALID',
  'SCOPE_EMPTY',
  'SCOPE_CHANGED',
  'SCOPE_UNSUPPORTED',
  'CAPABILITY_UNAVAILABLE',
  'EVIDENCE_INCOMPLETE',
  'QUERY_INVALID',
  'INVALID_UTF8',
  'DISABLED',
  'PAUSED',
  'SUPERSEDED',
  'BUSY',
  'TIMEOUT',
  'NAVIGATION_REJECTED',
  'API_VERSION_UNSUPPORTED',
  'INTERNAL_FAILURE',
  'GRAPH_REQUEST_INVALID',
  'GRAPH_SCOPE_UNSUPPORTED',
  'GRAPH_DISABLED',
  'GRAPH_UNAVAILABLE',
  'GRAPH_BUSY',
  'GRAPH_CANCELLED',
  'GRAPH_TIMEOUT',
  'GRAPH_LIMIT',
  'GRAPH_SOURCE_STALE',
  'GRAPH_INDEX_UNAUTHENTICATED',
  'GRAPH_EVIDENCE_INVALID',
  'GRAPH_EVIDENCE_MISSING',
  'GRAPH_MAPPING_INVALID',
  'ADVANCED_CONFIG_INVALID',
  'ADVANCED_RESOURCE_REFUSED',
  'ADVANCED_UNAVAILABLE',
  'ADVANCED_PROTOCOL_INVALID',
  'ADVANCED_TIMEOUT',
  'ADVANCED_EXIT',
  'ADVANCED_CANCELLED',
]);
export const safeCode = (value: unknown): string | null =>
  value === null
    ? null
    : typeof value === 'string' && CODES.has(value)
      ? value
      : 'INTERNAL_FAILURE';
export type SearchStatus = EngineState & {
  enabled: boolean;
  paused: boolean;
  advancedTransport: AdvancedHealth;
  advancedIngestion: IngestionStatus;
  capabilityReadiness: {
    lexical: EngineState['status'];
    dense: 'unavailable';
    hybrid: 'unavailable';
  };
};
export type RerankState = {
  phase: 'running' | 'results' | 'error';
  error: ProviderFailureCode | null;
  hits: readonly RerankedHit[];
};
export type GenerationState = {
  phase: 'running' | 'results' | 'error';
  error: ProviderFailureCode | null;
  hits: readonly GeneratedEvidenceClaim[];
};
export type UiState = {
  rerank?: RerankState;
  generation?: GenerationState;
  phase: 'idle' | 'searching' | 'results' | 'error';
  message: string;
  response: SearchResponse | null;
};
export type EvidenceOperationProjection = Readonly<{
  disposed: boolean;
  pending: boolean;
  retired: boolean;
  busy: boolean;
  state: Pick<RerankState | GenerationState, 'phase' | 'error'> | undefined;
}>;

/** Read-only UI state only: source observation and all state refreshes remain with the controller. */
export function uiSnapshot(state: UiState, sourceCurrent: boolean): UiState {
  return sourceCurrent
    ? structuredClone(state)
    : {
        phase: 'idle',
        message: 'Results cleared; search to verify current sources.',
        response: null,
      };
}

/** Maps already-observed role state to public metadata without creating readiness or authority. */
export function evidenceOperationSnapshot({
  disposed,
  pending,
  retired,
  busy,
  state,
}: EvidenceOperationProjection): AiOperationStatus {
  if (disposed) return { phase: 'idle', error: null };
  if (retired) return { phase: 'failed', error: state?.error ?? 'NOT_READY' };
  if (pending) return { phase: 'permission-required', error: null };
  if (busy) return { phase: 'busy', error: null };
  if (state?.phase === 'error') return { phase: 'failed', error: state.error ?? 'NOT_READY' };
  return { phase: state?.phase === 'results' ? 'complete' : 'idle', error: null };
}
const count = (value: number | undefined): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
function coverageCounts(value: AttachmentCoverage['pdf'] | undefined): AttachmentCoverage['pdf'] {
  return {
    ok: count(value?.ok),
    partial: count(value?.partial),
    empty: count(value?.empty),
    failed: count(value?.failed),
    unsupported: count(value?.unsupported),
    unavailable: count(value?.unavailable),
  };
}
export function statusSnapshot(
  engine: EngineState | undefined,
  enabled: boolean,
  paused: boolean,
  error: string | null,
  advanced?: AdvancedHealth,
  ingestion?: IngestionStatus,
): SearchStatus {
  enabled = enabled === true;
  paused = paused === true;
  const state = engine ?? {
    status: error ? 'failed' : 'initializing',
    generationId: null,
    sources: 0,
    records: 0,
    busy: false,
    error,
    maintenanceWarning: null,
  };
  const knownState = ['initializing', 'ready', 'degraded', 'failed', 'unavailable'].includes(
    state.status,
  )
    ? state.status
    : 'failed';
  const status = !enabled
    ? 'unavailable'
    : paused && knownState === 'ready'
      ? 'degraded'
      : knownState;
  const coverage = state.attachmentCoverage;
  const safeCoverage: AttachmentCoverage | undefined = coverage
    ? {
        pdf: coverageCounts(coverage.pdf),
        docx: coverageCounts(coverage.docx),
        xlsx: coverageCounts(coverage.xlsx),
        pptx: coverageCounts(coverage.pptx),
        archimate: coverageCounts(coverage.archimate),
        csv: coverageCounts(coverage.csv),
        txt: coverageCounts(coverage.txt),
        ocr: 'unavailable',
      }
    : undefined;
  return {
    ...(safeCoverage ? { attachmentCoverage: safeCoverage } : {}),
    status,
    generationId: isDigest(state.generationId) ? state.generationId : null,
    sources: count(state.sources),
    records: count(state.records),
    busy: state.busy === true,
    error: safeCode(error ?? (!enabled ? 'DISABLED' : state.error)),
    maintenanceWarning: safeCode(state.maintenanceWarning),
    enabled,
    paused,
    advancedTransport: advanced ?? {
      profile: 'none',
      status: 'disabled',
      error: null,
      transportOnly: true,
    },
    advancedIngestion: ingestion ?? {
      status: 'disabled',
      error: null,
      lastFormat: null,
      searchReady: false,
    },
    capabilityReadiness: {
      lexical: status,
      dense: 'unavailable',
      hybrid: 'unavailable',
    },
  };
}
export function diagnostics(status: SearchStatus): string {
  // Reconstruct, rather than serialize a caller-owned object or engine state.
  return JSON.stringify(
    {
      apiVersion: 1,
      profile: status.attachmentCoverage
        ? 'standalone-native-document-lexical'
        : 'standalone-markdown-lexical',
      ...statusSnapshot(
        status,
        status.enabled,
        status.paused,
        status.error,
        status.advancedTransport,
        status.advancedIngestion,
      ),
    },
    null,
    2,
  );
}
