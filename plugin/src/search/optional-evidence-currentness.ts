import { configDigest } from '../ai/disclosure';
import type { GenerationPolicyPort, RerankPolicyPort } from '../ai/generation-policy';
import type { ProviderConfig, ProviderPreference } from '../ai/contracts';
import type { RerankAdmission } from '../ai/rerank-profile';
import type { PreparedEvidencePreviewPort } from './prepared-evidence-preview-owner';
import type { GenerationTransition } from './generation-transition-owner';
import type {
  ActiveEvidenceOperation,
  BoundGenerationCredential,
  EvidenceRole,
  PendingEvidencePreview,
  RerankPreview,
} from './optional-evidence-contracts';
import type { PreparationIdentity } from './optional-policy-preparation';

type PolicyPort = GenerationPolicyPort | RerankPolicyPort | undefined;

type PolicyPreparationCurrentPort = Readonly<{
  preparation(): PreparationIdentity | undefined;
  prepared(role: EvidenceRole): PendingEvidencePreview | undefined;
  revision(): number;
  sharedTransition(): boolean;
  disposed(): boolean;
  credentialCurrent(credential: BoundGenerationCredential): boolean;
  configurationCurrent(preview: RerankPreview): boolean;
  profileCurrent(preview: RerankPreview): boolean;
  policy(role: EvidenceRole): PolicyPort;
}>;

/** Preserves policy preparation ownership without creating another policy authority. */
export function optionalPolicyPreparationCurrent(
  role: EvidenceRole,
  preparation: PreparationIdentity,
  pending: PendingEvidencePreview,
  preview: RerankPreview,
  policy: Exclude<PolicyPort, undefined>,
  viewOwner: object,
  host: PolicyPreparationCurrentPort,
): boolean {
  return (
    policyPreparationOwned(role, preparation, pending, preview, host) &&
    !!pending.credential &&
    pending.credential.viewOwner === viewOwner &&
    host.credentialCurrent(pending.credential) &&
    host.configurationCurrent(preview) &&
    host.profileCurrent(preview) &&
    host.policy(role) === policy &&
    host.prepared(role) === pending &&
    host.revision() === preview.revision &&
    !preparation.abort.signal.aborted
  );
}

function policyPreparationOwned(
  role: EvidenceRole,
  preparation: PreparationIdentity,
  pending: PendingEvidencePreview,
  preview: RerankPreview,
  host: PolicyPreparationCurrentPort,
): boolean {
  return (
    host.preparation() === preparation &&
    !preparation.abort.signal.aborted &&
    host.prepared(role) === pending &&
    pending.preview.sequence === preview.sequence &&
    host.revision() === preview.revision &&
    !host.sharedTransition() &&
    !host.disposed()
  );
}

type RerankProfileCurrentPort = Readonly<{
  rerankPort(): PreparedEvidencePreviewPort | undefined;
  admission(config: ProviderConfig, scopeId: string): RerankAdmission;
  revoke(): void;
}>;

/** The rerank profile is an admission fence, not a second configuration authority. */
export function optionalEvidenceProfileCurrent(
  preview: RerankPreview,
  checkConfig: boolean,
  host: RerankProfileCurrentPort,
): boolean {
  if (preview.role !== 'reranking') return true;
  try {
    const port = host.rerankPort();
    const config = checkConfig ? port?.config() : preview.config;
    const scopeId = checkConfig ? port?.scopeId() : preview.scopeId;
    if (config?.state !== 'configured' || scopeId !== preview.scopeId) {
      host.revoke();
      return false;
    }
    const admission = host.admission(config, scopeId);
    return (
      admission.bindingDigest === preview.runtimeProfileBinding &&
      admission.profileDigest === preview.runtimeProfileDigest
    );
  } catch {
    return false;
  }
}

type ConfirmationCurrentPort = Readonly<{
  enabled(): boolean;
  paused(): boolean;
  revision(): number;
  disposed(): boolean;
  sharedTransition(): boolean;
  profileCurrent(preview: RerankPreview): boolean;
  policy(role: EvidenceRole): PolicyPort;
  policyCurrent(role: EvidenceRole, pending: PendingEvidencePreview): boolean;
  configurationCurrent(preview: RerankPreview): boolean;
  credentialCurrent(credential: BoundGenerationCredential): boolean;
  active(role: EvidenceRole): ActiveEvidenceOperation | undefined;
  transition(): GenerationTransition | undefined;
  indexGeneration(): string | null | undefined;
  responseGeneration(): string | null | undefined;
}>;

/** Revalidates exact source, policy and credential fences at confirmation boundaries. */
export function optionalEvidenceConfirmationCurrent(
  role: EvidenceRole,
  approved: RerankPreview,
  pending: PendingEvidencePreview,
  credential: BoundGenerationCredential | undefined,
  port: PreparedEvidencePreviewPort,
  policyPort: PolicyPort,
  transition: GenerationTransition | undefined,
  operation: ActiveEvidenceOperation | undefined,
  host: ConfirmationCurrentPort,
): boolean {
  const config = port.config();
  return (
    confirmationSourceCurrent(role, approved, port, config, host) &&
    (!credential ||
      (host.configurationCurrent(approved) &&
        optionalEvidenceCredentialCurrent(role, credential, transition, operation, host))) &&
    host.policy(role) === policyPort &&
    host.policyCurrent(role, pending) &&
    (!credential ||
      optionalEvidenceCredentialCurrent(role, credential, transition, operation, host)) &&
    host.revision() === approved.revision &&
    !host.disposed() &&
    !host.sharedTransition()
  );
}

function confirmationSourceCurrent(
  role: EvidenceRole,
  approved: RerankPreview,
  port: PreparedEvidencePreviewPort,
  config: ProviderPreference,
  host: ConfirmationCurrentPort,
): boolean {
  return (
    !host.disposed() &&
    host.enabled() &&
    !host.paused() &&
    host.revision() === approved.revision &&
    host.profileCurrent(approved) &&
    port.scopeId() === approved.scopeId &&
    config.state === 'configured' &&
    configDigest(role, config) === configDigest(role, approved.config) &&
    host.indexGeneration() === host.responseGeneration() &&
    host.responseGeneration() === approved.hits[0]?.indexGenerationId
  );
}

function optionalEvidenceCredentialCurrent(
  role: EvidenceRole,
  credential: BoundGenerationCredential,
  transition: GenerationTransition | undefined,
  operation: ActiveEvidenceOperation | undefined,
  host: Pick<ConfirmationCurrentPort, 'active' | 'credentialCurrent' | 'transition'>,
): boolean {
  return (
    host.credentialCurrent(credential) &&
    (operation ? host.active(role) === operation : host.transition() === transition)
  );
}
