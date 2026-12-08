import {
  BOUNDS,
  StandaloneError,
  validPath,
  type EvidenceHit,
  type IndexGeneration,
  type SearchRequest,
  type SearchResponse,
} from './contracts';
import type { AttachmentPort } from './attachment-port';
import type { AttachmentAuthority } from './attachment-extraction';
import {
  collectAttachmentCards,
  filterAttachmentCards,
  type AttachmentLinkResolver,
} from './attachment-cards';
import { verifyOriginalRange } from './selection-range';
import {
  collectLexicalCandidates,
  orderLexicalCandidates,
  prepareLexicalQuery,
  prepareLexicalSelection,
} from './lexical-candidates';
import { lexicalCompletion, projectLexicalResponse, searchInventoryDrift } from './search-response';
import { collectVerifiedEvidence, finalizeEvidenceHits } from './search-evidence';
import type { SegmentedGeneration, SegmentedGenerationStore } from './segmented-generation';
import type { SourceProvider } from './source';
import type { EngineState } from './engine-contracts';
import { SOURCE_FULL_AUDIT_INTERVAL_MS } from './shared';

type Generation = IndexGeneration | SegmentedGeneration;

/** Narrow engine-owned capabilities for one immutable lexical generation. */
export type LexicalExecutionCapabilities = Readonly<{
  provider: SourceProvider;
  attachments?: AttachmentPort;
  resolveAttachmentLink?: AttachmentLinkResolver;
  segmentedStore: () => SegmentedGenerationStore | null;
  hardAllows: (path: string) => boolean;
  requireScope: () => void;
  sourceScopeCurrent: () => boolean;
  stopped: () => boolean;
  current: () => boolean;
  visibleFailure: () => string | null;
  snapshotCurrent: () => boolean;
  generationIdentityCurrent: () => boolean;
  unavailableAttachments: () => Iterable<string>;
  attachmentAdmissionDeferred: () => boolean;
  previousHints: () => readonly string[] | null;
  verifiedAt: () => number;
  now: () => number;
  state: () => EngineState;
  busy: () => boolean;
  requestReconcile: () => void;
  canReconcile: () => boolean;
}>;

export async function executeLexicalQuery(
  request: SearchRequest,
  captured: Readonly<{ generation: Generation | null; revision: number }>,
  capabilities: LexicalExecutionCapabilities,
): Promise<SearchResponse> {
  const { generation: gen } = captured;
  const range = request.range;
  const response = (
    status: SearchResponse['status'],
    error: string | null,
    hits: EvidenceHit[],
    stale: number,
    snapshot: Generation | null = gen,
  ) => projectLexicalResponse(request, status, error, hits, stale, snapshot);
  const denied = (reason: string) => response('failed', reason, [], 0, null);
  const admission = admitLexicalQuery(request, gen, capabilities);
  if (!admission.ok)
    return admission.keepGeneration
      ? response('failed', admission.error, [], 0)
      : denied(admission.error);
  const { generation, unavailableFormats } = admission;
  try {
    const paths = await capabilities.provider.list();
    capabilities.requireScope();
    const hints = await capabilities.provider.versionHints(paths);
    capabilities.requireScope();
    const { drift, due } = assessInventory(generation, paths, hints, capabilities);
    if (range) {
      assertSelectedRange(generation, range, paths);
      capabilities.requireScope();
      const bytes = await capabilities.provider.read(range.sourceId);
      capabilities.requireScope();
      verifyOriginalRange(range, bytes);
      if (!capabilities.snapshotCurrent()) throw new StandaloneError('SOURCE_STALE');
    }
    const {
      query,
      predicates,
      nativeCurrent,
      authority,
      cardIndex,
      cardFilter,
      candidates,
      segmentedDocs,
    } = planLexicalCandidates(request, generation, range, capabilities);
    if (segmentedDocs.length) {
      const store = capabilities.segmentedStore();
      if (!store) throw new StandaloneError('INDEX_INCOMPATIBLE');
      const materialized = await store.candidates(segmentedDocs, {
        literal: query.literal,
        needle: query.needle,
        tokens: query.tokens,
        mandatoryIds: query.mandatoryIds,
        limit: Math.min(BOUNDS.limit * 8, BOUNDS.practicalSources + request.limit),
      });
      capabilities.requireScope();
      for (const row of materialized) candidates.push(row);
    }
    orderLexicalCandidates(candidates);
    const { hits, stale, nativeVerified } = await collectVerifiedEvidence({
      candidates,
      documents: generation.documents,
      provider: capabilities.provider,
      attachments: capabilities.attachments,
      resolveAttachmentLink: capabilities.resolveAttachmentLink,
      authority,
      current: nativeCurrent,
      requireCurrent: capabilities.requireScope,
      generationId: generation.generationId,
      request,
      range,
      predicates,
      cardFilter,
      cardIndex,
    });
    if (range) {
      capabilities.requireScope();
      const currentPaths = await capabilities.provider.list();
      capabilities.requireScope();
      const bytes = await capabilities.provider.read(range.sourceId);
      capabilities.requireScope();
      verifyOriginalRange(range, bytes);
      assertCurrentRange(range, currentPaths, stale, capabilities.snapshotCurrent);
    }
    return finishLexicalQuery(request, generation, capabilities, {
      hits,
      stale,
      nativeVerified,
      nativeCurrent,
      drift,
      due,
      unavailableFormats,
    });
  } catch (error) {
    if (capabilities.canReconcile()) capabilities.requestReconcile();
    const revoked = capabilities.visibleFailure();
    return revoked ? denied(revoked) : response('failed', code(error), [], 0);
  }
}

function assessInventory(
  generation: Generation,
  paths: readonly string[],
  hints: readonly string[],
  capabilities: LexicalExecutionCapabilities,
) {
  const drift = searchInventoryDrift(
    generation.documents,
    capabilities.unavailableAttachments(),
    paths,
    hints,
    capabilities.previousHints(),
  );
  const age = capabilities.now() - capabilities.verifiedAt();
  const due = age < 0 || age >= SOURCE_FULL_AUDIT_INTERVAL_MS;
  if ((drift || due) && capabilities.canReconcile()) capabilities.requestReconcile();
  return { drift, due };
}

function assertSelectedRange(
  generation: Generation,
  range: NonNullable<SearchRequest['range']>,
  paths: readonly string[],
): void {
  const selected = generation.documents.find((doc) => doc.sourceId === range.sourceId);
  if (!selected || selected.sha256 !== range.sourceSha256 || !paths.includes(range.sourceId))
    throw new StandaloneError('SOURCE_STALE');
}

function assertCurrentRange(
  range: NonNullable<SearchRequest['range']>,
  paths: readonly string[],
  stale: number,
  current: () => boolean,
): void {
  if (!paths.includes(range.sourceId) || stale || !current())
    throw new StandaloneError('SOURCE_STALE');
}

/** Publish only after live evidence checks, reconciliation and the final authority cut. */
function finishLexicalQuery(
  request: SearchRequest,
  generation: Generation,
  capabilities: LexicalExecutionCapabilities,
  result: {
    hits: EvidenceHit[];
    stale: number;
    nativeVerified: boolean;
    nativeCurrent: () => boolean;
    drift: boolean;
    due: boolean;
    unavailableFormats: boolean | undefined;
  },
): SearchResponse {
  const { hits, stale, nativeVerified, nativeCurrent, drift, due, unavailableFormats } = result;
  finalizeEvidenceHits(hits, nativeVerified && !nativeCurrent());
  if (stale && capabilities.canReconcile()) capabilities.requestReconcile();
  const revoked = capabilities.visibleFailure();
  if (revoked) return projectLexicalResponse(request, 'failed', revoked, [], 0, null);
  const state = capabilities.state();
  const outcome = lexicalCompletion({
    unavailableFormats,
    drift,
    due,
    switched: !capabilities.generationIdentityCurrent(),
    status: state.status,
    busy: capabilities.busy(),
    stale,
    error: state.error,
  });
  return projectLexicalResponse(request, outcome.status, outcome.error, hits, stale, generation);
}

type Admission =
  | {
      ok: true;
      generation: Generation;
      unavailableFormats: boolean | undefined;
    }
  | { ok: false; error: string; keepGeneration: boolean };

function admitLexicalQuery(
  request: SearchRequest,
  generation: Generation | null,
  capabilities: LexicalExecutionCapabilities,
): Admission {
  const deny = (error: string, keepGeneration = false): Admission => ({
    ok: false,
    error,
    keepGeneration,
  });
  if (!capabilities.sourceScopeCurrent()) return deny('SEARCH_SCOPE_INVALID');
  if (capabilities.stopped()) return deny('LIFECYCLE_INVALID');
  if (request.requestedMode !== 'lexical') return deny('CAPABILITY_UNAVAILABLE', true);
  if (!generation) return deny(capabilities.state().error ?? 'INDEX_UNAVAILABLE');
  if (!capabilities.attachments && request.scope?.some((path) => !validPath(path)))
    return deny('INVALID_REQUEST');
  const unavailableFormats =
    !capabilities.attachments && request.formats?.some((format) => format !== 'markdown');
  if (unavailableFormats && !request.formats?.includes('markdown'))
    return deny('CAPABILITY_UNAVAILABLE');
  return { ok: true, generation, unavailableFormats };
}

/** Build the bounded candidate plan using the existing canonical selection and
 * card authority. No mutable generation or independent index is introduced. */
function planLexicalCandidates(
  request: SearchRequest,
  gen: Generation,
  range: SearchRequest['range'],
  capabilities: LexicalExecutionCapabilities,
) {
  const query = prepareLexicalQuery(request);
  const selection = prepareLexicalSelection(request);
  const { scope, folderAllows, predicates } = selection;
  const nativeCurrent = () =>
    capabilities.current() &&
    capabilities.snapshotCurrent() &&
    !capabilities.attachmentAdmissionDeferred();
  const authority: AttachmentAuthority = {
    current: nativeCurrent,
    allows: (path) => nativeCurrent() && capabilities.hardAllows(path),
  };
  const cardIndex =
    capabilities.attachments && capabilities.resolveAttachmentLink && !range && nativeCurrent()
      ? collectAttachmentCards(
          gen.documents,
          capabilities.resolveAttachmentLink,
          (path) => authority.allows(path) && folderAllows(path),
          scope,
        )
      : new Map();
  const cardFilter = predicates.length > 0 || request.metadata !== undefined;
  const attachmentAdmitted = (sourceId: string) =>
    !capabilities.attachmentAdmissionDeferred() &&
    (!cardFilter ||
      filterAttachmentCards(cardIndex.get(sourceId) ?? [], predicates, request.metadata).length >
        0);
  const { candidates, segmented: segmentedDocs } = collectLexicalCandidates({
    documents: gen.documents,
    metadata: request.metadata,
    range,
    query,
    selection,
    attachmentsEnabled: !!capabilities.attachments,
    attachmentAdmitted,
  });
  return {
    query,
    predicates,
    nativeCurrent,
    authority,
    cardIndex,
    cardFilter,
    candidates,
    segmentedDocs,
  };
}

function code(error: unknown): string {
  return error instanceof StandaloneError ? error.code : 'IO_FAILURE';
}
