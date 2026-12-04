import { ProviderFailure, type ProviderConfig } from '../ai/contracts';
import type { Classification } from '../ai/disclosure';
import type { GenerationCredentialStamp } from '../ai/generation-credential';
import type { GenerationPolicyPort } from '../ai/generation-policy';
import { StandaloneError } from '../standalone/contracts';
import type {
  ActiveScopedRetrieval,
  RetainedScopedTurn,
  RetainedChatSessionOwner,
} from './retained-chat-contracts';
import type { RetainedChatClassificationDraft } from './retained-generation-lifecycle';
import { retainedDraftView, retainedInputBytes } from './retained-generation-projection';

export type RetainedDraftPort = Readonly<{
  current(
    operation: ActiveScopedRetrieval,
    retained: RetainedScopedTurn,
    stamp: GenerationCredentialStamp,
  ): { binding: string; config: ProviderConfig };
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
  clearHistory(session: RetainedChatSessionOwner): void;
  selectedPolicy(): GenerationPolicyPort | undefined;
  nextSequence(): number;
}>;
function withRetainedGeneration<T>(
  operation: ActiveScopedRetrieval,
  releaseRetired: () => void,
  action: () => T,
): T {
  operation.startWork();
  operation.retained!.generation.start();
  try {
    return action();
  } finally {
    operation.retained!.generation.finish();
    operation.finishWork();
    releaseRetired();
  }
}
/** Classifications are explicit, per detached item attestations.  Unknown and
 * restrictive labels never become consent by omission or by a bulk choice. */
export function createRetainedDraft(
  operation: ActiveScopedRetrieval | undefined,
  stamp: GenerationCredentialStamp,
  port: RetainedDraftPort,
): RetainedChatClassificationDraft {
  const retained = operation?.retained;
  if (!operation || !retained || operation.inFlight || !retained.response || !retained.question)
    throw new ProviderFailure('NOT_READY');
  return withRetainedGeneration(operation, port.releaseRetired, () => {
    const { binding, config } = port.current(operation, retained, stamp);
    if (retained.response!.status !== 'ok' || !retained.response!.hits.length) {
      port.retire(operation, 'INSUFFICIENT_EVIDENCE');
      throw new StandaloneError('INSUFFICIENT_EVIDENCE');
    }
    retainedInputBytes(retained.question!, retained.response!.hits, config);
    const labels = new Map<string, Classification>();
    const view = retainedDraftView(
      port.nextSequence,
      retained.question!,
      retained.response!,
      stamp,
      labels,
      retained.prior,
    );
    retained.generation.replaceDraft({
      view,
      configuration: binding,
      stamp: Object.freeze({ ...stamp }),
      labels,
    });
    return view;
  });
}
export function attestRetainedDraft(
  operation: ActiveScopedRetrieval | undefined,
  draft: RetainedChatClassificationDraft,
  itemId: string,
  classification: Classification | 'blocked',
  port: RetainedDraftPort,
): RetainedChatClassificationDraft {
  const retained = operation?.retained,
    record = retained?.generation.draft;
  if (!operation || !retained || operation.inFlight || !record || record.view !== draft)
    throw new ProviderFailure('DISCLOSURE_DENIED');
  return withRetainedGeneration(operation, port.releaseRetired, () => {
    port.current(operation, retained, record.stamp);
    const known = [
      draft.question.id,
      ...draft.priorQuestions.map((item) => item.id),
      ...draft.evidence.map((item) => item.id),
    ];
    if (!known.includes(itemId)) throw new ProviderFailure('DISCLOSURE_DENIED');
    if (classification !== 'synthetic' && classification !== 'public') {
      port.clearHistory(retained.session);
      port.retire(operation, 'DISCLOSURE_DENIED');
      throw new ProviderFailure('DISCLOSURE_DENIED');
    }
    if (port.selectedPolicy() && draft.evidence.some((item) => item.id === itemId))
      throw new ProviderFailure('DISCLOSURE_DENIED');
    retained.generation.invalidatePreview();
    record.labels.set(itemId, classification);
    const view = retainedDraftView(
      port.nextSequence,
      retained.question!,
      retained.response!,
      record.stamp,
      record.labels,
      retained.prior,
    );
    retained.generation.replaceDraft({ ...record, view });
    return view;
  });
}
