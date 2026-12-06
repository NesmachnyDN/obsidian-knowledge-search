import {
  makeGeneration,
  StandaloneError,
  type IndexGeneration,
  type SourceVersion,
} from './contracts';
import type { HardSearchScope } from './hard-search-scope';
import { currentProjection, type ReconciliationInventory } from './reconciliation-inventory';
import { loadedStatus } from './engine-state';
import type { EngineState } from './engine-contracts';
import type {
  GenerationReconciliationState,
  ActiveGeneration,
} from './generation-reconciliation-state';
import type { GenerationStore } from './storage';
import type { SegmentedGenerationStore } from './segmented-generation';
import {
  segmentedAttachment,
  segmentedGenerationId,
  type MixedDocument,
  type MixedInput,
} from './segmented-format';

/** Validate a candidate without switching CURRENT or changing the active generation. */
export function planReconciliationPublication(
  rootId: string,
  draft: ReconciliationInventory,
  segmented: boolean,
  scope: HardSearchScope | undefined,
  generationAllowed: (generation: IndexGeneration) => boolean,
): {
  next: IndexGeneration | null;
  allowedDocuments: MixedInput[];
  candidateId: string | null;
} {
  const next = segmented ? null : makeGeneration(rootId, draft.documents() as SourceVersion[]);
  const allowedDocuments = draft.documents();
  if (scope && allowedDocuments.some((doc) => !scope.allows(doc.sourceId)))
    throw new StandaloneError('SEARCH_SCOPE_RESTRICTED');
  if (next && !generationAllowed(next)) throw new StandaloneError('SEARCH_SCOPE_RESTRICTED');
  const reusableMixed = allowedDocuments.every(
    (doc) => doc.sourceType === 'markdown' || segmentedAttachment(doc),
  );
  const candidateId =
    next?.generationId ??
    (reusableMixed ? segmentedGenerationId(rootId, allowedDocuments as MixedDocument[]) : null);
  return { next, allowedDocuments, candidateId };
}

/** Admit only the original store's authenticated load into the existing generation owner. */
export function admitLoadedGeneration(
  result:
    | Awaited<ReturnType<GenerationStore['load']>>
    | Awaited<ReturnType<SegmentedGenerationStore['load']>>,
  state: GenerationReconciliationState,
  generationAllowed: (generation: ActiveGeneration) => boolean,
  recordState: (status: EngineState['status'], error: string | null) => void,
): boolean {
  // An authenticated rollback may still be inadmissible in the current
  // scope. Never expose it or reuse its parsed documents while rebuilding.
  const excluded = result.generation !== null && !generationAllowed(result.generation);
  state.load(excluded ? null : result.generation, result.recovered || excluded);
  const migration = state.generation?.documents.some(
    (doc) => doc.sourceType !== 'markdown' || !currentProjection(doc),
  );
  const loadError = result.error ?? (migration ? 'RECONCILING' : null);
  recordState(
    loadedStatus(excluded, !!result.generation, result.error, loadError, result.recovered),
    excluded ? 'SEARCH_SCOPE_RESTRICTED' : loadError,
  );
  // Unknown, foreign or corrupt cache must not be silently overwritten at startup.
  return !(!result.generation && result.error);
}
