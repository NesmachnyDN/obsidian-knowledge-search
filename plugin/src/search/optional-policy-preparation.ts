import { ProviderFailure, type CallContext } from '../ai/contracts';
import { bindActiveDeadline, remainingOperationMs } from '../ai/active-deadline';
import type {
  GenerationPolicyPort,
  RerankPolicyPort,
  GenerationPolicyBinding,
} from '../ai/generation-policy';
import type { OptionalPolicyOperationOwner } from './optional-policy-operation-owner';
import type {
  EvidenceRole,
  PendingEvidencePreview,
  RerankPreview,
  BoundGenerationCredential,
} from './optional-evidence-contracts';
type PolicyPort = GenerationPolicyPort | RerankPolicyPort;
export type PreparationIdentity = ReturnType<
  OptionalPolicyOperationOwner<PendingEvidencePreview, object>['claimPreparation']
>;
type PolicyPreparationPort = Readonly<{
  admit(role: EvidenceRole, viewOwner: object): PolicyPort;
  prepare(role: EvidenceRole, token: string, viewOwner: object): RerankPreview;
  prepared(role: EvidenceRole): PendingEvidencePreview | undefined;
  owns(
    preparation: PreparationIdentity,
    pending: PendingEvidencePreview,
    preview: RerankPreview,
    policy: PolicyPort,
    viewOwner: object,
  ): boolean;
  evaluate(
    preview: RerankPreview,
    context: CallContext,
    credential: BoundGenerationCredential,
    current: () => boolean,
  ): Promise<GenerationPolicyBinding>;
  schedule(role: EvidenceRole, pending: PendingEvidencePreview, delay: number): void;
  currentPreview(role: EvidenceRole): PendingEvidencePreview | undefined;
  emit(): void;
  cancel(role: EvidenceRole): void;
}>;
export async function prepareOptionalPolicy(
  role: EvidenceRole,
  token: string,
  viewOwner: object,
  owner: Pick<
    OptionalPolicyOperationOwner<PendingEvidencePreview, object>,
    'claimPreparation' | 'bindPreparation' | 'releasePreparation'
  >,
  host: PolicyPreparationPort,
): Promise<RerankPreview> {
  const policy = host.admit(role, viewOwner);
  const preparation = owner.claimPreparation(role);
  let pending: PendingEvidencePreview | undefined;
  try {
    // Do not publish a credential-bearing policy preview before the exact
    // host binding exists.  An observer must only ever see a preview whose
    // synchronous currentness guard can validate its selected policy port.
    const preview = host.prepare(role, token, viewOwner);
    pending = host.prepared(role);
    owner.bindPreparation(preparation, pending);
    if (pending) pending.policyPort = policy;
    const owns = () => !!pending && host.owns(preparation, pending, preview, policy, viewOwner);
    if (!owns()) throw new ProviderFailure('CANCELLED');
    const context = bindActiveDeadline(
      {
        signal: preparation.abort.signal,
        deadlineUnixMs: Math.min(
          preview.expiresUnixMs,
          Date.now() + preview.config.limits.timeoutMs,
        ),
      },
      preview.config.limits.timeoutMs,
    );
    owner.bindPreparation(preparation, pending, context);
    const binding = await host.evaluate(preview, context, pending!.credential!, owns);
    if (!owns()) throw new ProviderFailure('CANCELLED');
    pending!.preview = Object.freeze({
      ...preview,
      policy: binding,
      expiresUnixMs: binding.deadlineUnixMs,
    }) as RerankPreview;
    pending!.policyContext = context;
    pending!.policyAbort = preparation.abort;
    host.schedule(role, pending!, remainingOperationMs(context));
    if (host.currentPreview(role) !== pending) throw new ProviderFailure('CANCELLED');
    host.emit();
    // Evidence listeners are synchronous and may replace or revoke policy.
    // Recheck after publication before returning a usable preview capability.
    if (host.currentPreview(role) !== pending) throw new ProviderFailure('CANCELLED');
    return structuredClone(pending!.preview);
  } catch (error) {
    if (pending && host.prepared(role) === pending) host.cancel(role);
    throw error instanceof ProviderFailure ? error : new ProviderFailure('DISCLOSURE_DENIED');
  } finally {
    owner.releasePreparation(preparation);
  }
}
