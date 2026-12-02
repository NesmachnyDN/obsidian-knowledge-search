import {
  makeGeneration,
  StandaloneError,
  type IndexGeneration,
  type SourceVersion,
} from './contracts';
import type { HardSearchScope } from './hard-search-scope';
import type { ReconciliationInventory } from './reconciliation-inventory';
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
): { next: IndexGeneration | null; allowedDocuments: MixedInput[]; candidateId: string | null } {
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
