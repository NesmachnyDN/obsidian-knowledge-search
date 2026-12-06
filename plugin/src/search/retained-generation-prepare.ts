import { ProviderFailure, type ProviderConfig, type CallContext } from '../ai/contracts';
import { deadlineFailure } from '../ai/active-deadline';
import type { GenerationCredentialStamp } from '../ai/generation-credential';
import type { GenerationPolicyBinding, GenerationPolicyPort } from '../ai/generation-policy';
import type { Classification } from '../ai/disclosure';
import { hash, type EvidenceHit } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { RerankPort } from './optional-evidence-contracts';
import type { ActiveScopedRetrieval, RetainedScopedTurn } from './retained-chat-contracts';
import {
  composeRetainedQuestion,
  type RetainedChatClassificationDraft,
  type RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';
import { retainedInputBytes } from './retained-generation-projection';

export type RetainedPreparationPort = Readonly<{
  current(
    operation: ActiveScopedRetrieval,
    retained: RetainedScopedTurn,
    stamp: GenerationCredentialStamp,
  ): { config: ProviderConfig; binding: string; scopeId: string; port: RerankPort };
  selectedPolicy(): GenerationPolicyPort | undefined;
  historyRevision(
    scope: ScopeSnapshot,
    config: ProviderConfig,
    port: GenerationPolicyPort | undefined,
  ): string | null;
  evaluatePolicy(
    preview: Pick<
      RetainedChatGenerationPreview,
      'config' | 'scopeId' | 'scopeDigest' | 'composedQuestion'
    >,
    scope: ScopeSnapshot,
    hits: readonly EvidenceHit[],
    stamp: GenerationCredentialStamp,
    context: CallContext,
    current: () => boolean,
  ): Promise<GenerationPolicyBinding>;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
}>;
export function prepareRetainedGeneration(
  operation: ActiveScopedRetrieval | undefined,
  draft: RetainedChatClassificationDraft,
  host: RetainedPreparationPort,
): Promise<RetainedChatGenerationPreview> {
  const retained = operation?.retained,
    record = retained?.generation.draft;
  if (
    !operation ||
    !retained ||
    operation.inFlight ||
    !record ||
    record.view !== draft ||
    retained.generation.preview
  )
    return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
  const allowed = (c: Classification) => c === 'synthetic' || c === 'public';
  if (
    !allowed(draft.question.classification) ||
    draft.priorQuestions.some((item) => !allowed(item.classification)) ||
    (!host.selectedPolicy() && draft.evidence.some((item) => !allowed(item.classification)))
  )
    return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
  operation.startWork();
  retained.generation.start();
  const result = new Promise<RetainedChatGenerationPreview>((resolve, reject) => {
    retained.rejectPreview = reject;
    void (async () => {
      try {
        const current = () => host.current(operation, retained, record.stamp);
        const { config, scopeId, port } = current();
        const lease = retained.lease!,
          hits = retained.response!.hits;
        const scopeDigest = hash(JSON.stringify(lease.snapshot));
        const composed = composeRetainedQuestion(draft);
        const inputBytes = retainedInputBytes(composed.text, hits, config);
        await lease.verify();
        current();
        for (const hit of hits) {
          await port.verify(structuredClone(hit));
          current();
        }
        if (
          scopeDigest !== hash(JSON.stringify(lease.snapshot)) ||
          retained.generation.draft !== record
        )
          throw new ProviderFailure('CANCELLED');
        Object.freeze(config.identity);
        Object.freeze(config.limits);
        Object.freeze(config);
        const bare = {
          ...draft,
          config,
          scopeId,
          scopeDigest,
          composedQuestion: Object.freeze(composed),
          expiresUnixMs: operation.context.deadlineUnixMs,
          inputBytes,
        };
        const policyPort = host.selectedPolicy();
        const historyRevision = host.historyRevision(lease.snapshot, config, policyPort);
        current();
        const policy = policyPort
          ? await host.evaluatePolicy(
              bare,
              lease.snapshot,
              hits,
              record.stamp,
              operation.context,
              () => {
                current();
                return retained.generation.draft === record && host.selectedPolicy() === policyPort;
              },
            )
          : undefined;
        current();
        if (
          host.selectedPolicy() !== policyPort ||
          host.historyRevision(lease.snapshot, config, policyPort) !== historyRevision
        )
          throw new ProviderFailure('CANCELLED');
        current();
        const preview = Object.freeze({ ...bare, ...(policy ? { policy } : {}) });
        retained.generation.replacePreview({
          view: preview,
          draft: record,
          policyPort,
          historyRevision,
        });
        resolve(preview);
      } catch (error) {
        const reason =
          deadlineFailure(operation.context) ??
          (error instanceof ProviderFailure ? error : new ProviderFailure('SOURCE_STALE'));
        // This preparation owns its terminal failure. Retire before notifying,
        // but do not let retirement's generic cancellation mask the typed cause.
        retained.rejectPreview = undefined;
        host.retire(operation, reason.code);
        reject(reason);
      } finally {
        retained.rejectPreview = undefined;
        retained.generation.finish();
        operation.finishWork();
        host.releaseRetired();
      }
    })();
  });
  return result;
}
