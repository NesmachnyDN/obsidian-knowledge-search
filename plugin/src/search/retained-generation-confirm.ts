import { ProviderFailure } from '../ai/contracts';
import { deadlineFailure, remainingOperationMs } from '../ai/active-deadline';
import type { GenerationCredentialAuthority } from '../ai/generation-credential';
import type { EvidenceGenerator, GeneratedEvidenceClaim } from '../ai/generation-evidence';
import type { GenerationPolicyPort } from '../ai/generation-policy';
import { hash } from '../standalone/contracts';
import type {
  ActiveScopedRetrieval,
  RetainedScopedTurn,
  RetainedChatTurnOwner,
} from './retained-chat-contracts';
import {
  retainedDisclosureGrant,
  type RetainedChatGenerationPreview,
  type RetainedPreview,
} from './retained-generation-lifecycle';
import { retainedPolicyInput } from './retained-generation-projection';
import { chatFailure, type ApiResult } from './controller-result';
import type { RetainedPreparationPort } from './retained-generation-prepare';

type RetainedConfirmationPort = RetainedPreparationPort &
  Readonly<{
    generator: Pick<EvidenceGenerator, 'run'>;
    credential: Pick<GenerationCredentialAuthority, 'secret' | 'revoke'>;
    preparePublication(
      retained: RetainedScopedTurn,
      preview: RetainedChatGenerationPreview,
      claims: readonly GeneratedEvidenceClaim[],
      policy: GenerationPolicyPort | undefined,
      revision: string | null,
    ): () => boolean;
    publicationCurrent(operation: ActiveScopedRetrieval): boolean;
  }>;
/** One-shot trusted-host consent.  The response is detached verified claims;
 * no grant, lease, raw provider body, or secret is returned. */
export async function confirmRetainedGeneration(
  operation: ActiveScopedRetrieval | undefined,
  owner: RetainedChatTurnOwner,
  preview: RetainedChatGenerationPreview,
  host: RetainedConfirmationPort,
): Promise<ApiResult<readonly GeneratedEvidenceClaim[]>> {
  const retained = operation?.retained,
    previewEnvelope = retained?.generation.preview;
  if (
    !operation ||
    !retained ||
    operation.inFlight ||
    !previewEnvelope ||
    previewEnvelope.view !== preview
  )
    return chatFailure('DISCLOSURE_DENIED');
  operation.startWork();
  try {
    // Consume before any callback or source verification can reenter.
    const envelope = retained.generation.consume(preview);
    if (!envelope) throw new ProviderFailure('DISCLOSURE_DENIED');
    const {
      config,
      binding,
      port,
      query,
      candidates,
      grant,
      current,
      policyCheck,
      context,
      providerDeadline,
    } = planConfirmedGeneration(operation, retained, preview, envelope, host);
    const claims = await host.generator.run(
      {
        config,
        scopeId: grant.scopeId,
        query: { text: query.text, classification: query.classification },
        candidates,
        grant,
      },
      host.credential.secret(owner, binding, envelope.draft.stamp),
      { signal: context.signal, deadlineUnixMs: providerDeadline },
      async (hit) => {
        const finishPhysicalRead = operation.beginPhysicalRead();
        try {
          if (!current()) throw new ProviderFailure('CANCELLED');
          await retained.lease!.verify();
          if (!current()) throw new ProviderFailure('CANCELLED');
          await port.verify(hit);
          if (!current()) throw new ProviderFailure('CANCELLED');
        } finally {
          finishPhysicalRead();
          host.releaseRetired();
        }
      },
      current,
      policyCheck,
    );
    return publishConfirmedGeneration(
      operation,
      retained,
      preview,
      envelope,
      host,
      current,
      claims,
      context,
    );
  } catch (error) {
    const code =
      deadlineFailure(operation.context)?.code ??
      (error instanceof ProviderFailure ? error.code : 'NOT_READY');
    host.retire(operation, code);
    return chatFailure(code);
  } finally {
    host.credential.revoke(owner);
    retained.generation.finish();
    operation.finishWork();
    host.releaseRetired();
  }
}

function checkConfirmedScope(
  retained: RetainedScopedTurn,
  preview: RetainedChatGenerationPreview,
  envelope: RetainedPreview,
  binding: string,
  scopeId: string,
): asserts retained is RetainedScopedTurn &
  Required<Pick<RetainedScopedTurn, 'response' | 'lease' | 'question'>> {
  if (
    binding !== envelope.draft.configuration ||
    !retained.response ||
    !retained.lease ||
    !retained.question ||
    preview.scopeId !== scopeId ||
    preview.scopeDigest !== hash(JSON.stringify(retained.lease.snapshot))
  )
    throw new ProviderFailure('CANCELLED');
}

function checkConfirmedDisclosure(
  query: RetainedChatGenerationPreview['composedQuestion'],
  candidates: readonly { classification: string }[],
  preview: RetainedChatGenerationPreview,
  host: RetainedConfirmationPort,
): void {
  if (
    (query.classification !== 'synthetic' && query.classification !== 'public') ||
    !!preview.policy !== !!host.selectedPolicy() ||
    (!preview.policy &&
      candidates.some(
        (candidate) =>
          candidate.classification !== 'synthetic' && candidate.classification !== 'public',
      ))
  )
    throw new ProviderFailure('DISCLOSURE_DENIED');
}

function planConfirmedGeneration(
  operation: ActiveScopedRetrieval,
  retained: RetainedScopedTurn,
  preview: RetainedChatGenerationPreview,
  envelope: RetainedPreview,
  host: RetainedConfirmationPort,
) {
  const { config, binding, port, scopeId } = host.current(
    operation,
    retained,
    envelope.draft.stamp,
  );
  checkConfirmedScope(retained, preview, envelope, binding, scopeId);
  const query = preview.composedQuestion,
    candidates = retained.response.hits.map((hit, index) => ({
      hit,
      classification: preview.policy
        ? ('unknown' as const)
        : preview.evidence[index]!.classification,
    }));
  checkConfirmedDisclosure(query, candidates, preview, host);
  // The retained 30s budget remains the turn authority.  Generation gets
  // a distinct, never-longer provider bound; every guard below rechecks
  // the original retained context before/after its own async boundaries.
  const context = operation.context;
  const providerDeadline = Math.min(context.deadlineUnixMs, Date.now() + config.limits.timeoutMs);
  const grant = retainedDisclosureGrant(
    preview,
    query,
    binding,
    scopeId,
    providerDeadline,
    candidates,
  );
  const current = (): boolean => {
    try {
      host.current(operation, retained, envelope.draft.stamp);
      const policyPort = host.selectedPolicy();
      if (
        !!preview.policy !== !!policyPort ||
        policyPort !== envelope.policyPort ||
        host.historyRevision(retained.lease!.snapshot, config, policyPort) !==
          envelope.historyRevision
      )
        return false;
      if (
        preview.policy &&
        policyPort &&
        !policyPort.current(
          retainedPolicyInput(
            preview,
            retained.lease!.snapshot,
            retained.response!.hits,
            envelope.draft.stamp,
            context,
          ),
          preview.policy,
        )
      )
        return false;
      host.current(operation, retained, envelope.draft.stamp);
      return !operation.retired && operation.inFlight && host.selectedPolicy() === policyPort;
    } catch {
      return false;
    }
  };
  const policyCheck = preview.policy
    ? () =>
        host.evaluatePolicy(
          preview,
          retained.lease!.snapshot,
          retained.response!.hits,
          envelope.draft.stamp,
          context,
          current,
        )
    : undefined;
  return {
    config,
    binding,
    port,
    query,
    candidates,
    grant,
    current,
    policyCheck,
    context,
    providerDeadline,
  };
}

function publishConfirmedGeneration(
  operation: ActiveScopedRetrieval,
  retained: RetainedScopedTurn,
  preview: RetainedChatGenerationPreview,
  envelope: RetainedPreview,
  host: RetainedConfirmationPort,
  current: () => boolean,
  claims: readonly GeneratedEvidenceClaim[],
  context: ActiveScopedRetrieval['context'],
): ApiResult<readonly GeneratedEvidenceClaim[]> {
  if (!current()) throw new ProviderFailure('CANCELLED');
  remainingOperationMs(context);
  const detached = structuredClone(claims);
  const publish = detached.length
    ? host.preparePublication(
        retained,
        preview,
        detached,
        envelope.policyPort,
        envelope.historyRevision,
      )
    : undefined;
  if (!current()) throw new ProviderFailure('CANCELLED');
  host.retire(operation, 'CANCELLED');
  if (!host.publicationCurrent(operation)) return chatFailure('CANCELLED');
  if (!publish) return chatFailure('INSUFFICIENT_EVIDENCE');
  return publish() ? { apiVersion: 1, ok: true, value: detached } : chatFailure('CANCELLED');
}
