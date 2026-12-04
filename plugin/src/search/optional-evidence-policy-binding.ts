import { ProviderFailure, type CallContext } from '../ai/contracts';
import {
  generationPolicyPayload,
  generationPolicySourceDigest,
  uniquePolicySources,
  type ProcessingPolicyInput,
  type ProcessingPolicyPort,
  type GenerationPolicyBinding,
  type GenerationPolicyGate,
} from '../ai/generation-policy';
import { hash } from '../standalone/contracts';
import type {
  EvidenceRole,
  RerankPreview,
  BoundGenerationCredential,
  PendingEvidencePreview,
} from './optional-evidence-contracts';

export function optionalEvidencePolicyInput<R extends EvidenceRole>(
  preview: RerankPreview,
  credential: BoundGenerationCredential,
  deadlineUnixMs: number,
  role: R,
): ProcessingPolicyInput<R> {
  const sources = preview.hits.map((hit) =>
    Object.freeze({
      sourceId: hit.sourceId,
      sourceSha256: hit.sourceSha256,
      excerptDigest: hash(hit.originalExcerpt),
    }),
  );
  if (preview.role !== role) throw new ProviderFailure('DISCLOSURE_DENIED');
  return Object.freeze({
    role,
    config: preview.config,
    scopeId: preview.scopeId,
    scopeBinding: hash(
      JSON.stringify([
        preview.revision,
        preview.sequence,
        preview.runtimeProfileBinding ?? null,
        preview.hits.map((hit) => [
          hit.indexGenerationId,
          hit.sourceId,
          hit.sourceSha256,
          hit.sourceLocators,
        ]),
      ]),
    ),
    scopeSources: uniquePolicySources(sources),
    ownerId: credential.stamp.hostId + ':' + credential.stamp.epoch,
    hostId: credential.stamp.hostId,
    credentialEpoch: credential.stamp.epoch,
    deadlineUnixMs,
    payloadDigest: generationPolicyPayload(
      preview.query,
      preview.hits.map((hit) => ({
        sourceId: hit.sourceId,
        sourceSha256: hit.sourceSha256,
        text: hit.originalExcerpt,
      })),
      role,
    ),
    sources,
  });
}

type SelectedPolicies = Readonly<{
  generation(): ProcessingPolicyPort<'generation'> | undefined;
  reranking(): ProcessingPolicyPort<'reranking'> | undefined;
}>;

function currentBinding<R extends EvidenceRole>(
  role: R,
  pending: PendingEvidencePreview,
  binding: GenerationPolicyBinding,
  credential: BoundGenerationCredential,
  select: () => ProcessingPolicyPort<R> | undefined,
): boolean {
  const port = select();
  const input = optionalEvidencePolicyInput(
    pending.preview,
    credential,
    binding.deadlineUnixMs,
    role,
  );
  return (
    !!port &&
    port === pending.policyPort &&
    binding.payloadDigest === input.payloadDigest &&
    binding.sourceDigest === generationPolicySourceDigest(input) &&
    binding.scopeBinding === input.scopeBinding &&
    port.current(input, binding) &&
    select() === port
  );
}

/** Synchronous guard only: never dispatches provider or policy work. */
export function optionalPolicyPreviewCurrent(
  role: EvidenceRole,
  pending: PendingEvidencePreview,
  policies: SelectedPolicies,
): boolean {
  const binding = pending.preview.policy;
  // Historical attested previews have neither a policy nor a lease.
  if (!binding) return !(role === 'generation' ? policies.generation() : policies.reranking());
  if (
    !pending.credential ||
    binding.deadlineUnixMs !== pending.preview.expiresUnixMs ||
    binding.deadlineUnixMs !== pending.policyContext?.deadlineUnixMs
  )
    return false;
  try {
    // Re-read selection after host currentness: a callback may revoke or reselect.
    return role === 'generation'
      ? currentBinding('generation', pending, binding, pending.credential, policies.generation)
      : currentBinding('reranking', pending, binding, pending.credential, policies.reranking);
  } catch {
    return false;
  }
}

function evaluateSelected<R extends EvidenceRole>(
  role: R,
  preview: RerankPreview,
  context: CallContext,
  credential: BoundGenerationCredential,
  current: () => boolean,
  gate: GenerationPolicyGate,
  select: () => ProcessingPolicyPort<R> | undefined,
): Promise<GenerationPolicyBinding> {
  const port = select();
  if (!port) throw new ProviderFailure('DISCLOSURE_DENIED');
  return gate.evaluate(
    port,
    optionalEvidencePolicyInput(preview, credential, context.deadlineUnixMs, role),
    context,
    () => current() && select() === port && current(),
  );
}

export async function evaluateOptionalPolicy(
  preview: RerankPreview,
  context: CallContext,
  credential: BoundGenerationCredential,
  current: () => boolean,
  gate: GenerationPolicyGate,
  policies: SelectedPolicies,
): Promise<GenerationPolicyBinding> {
  return preview.role === 'generation'
    ? evaluateSelected(
        'generation',
        preview,
        context,
        credential,
        current,
        gate,
        policies.generation,
      )
    : evaluateSelected(
        'reranking',
        preview,
        context,
        credential,
        current,
        gate,
        policies.reranking,
      );
}
