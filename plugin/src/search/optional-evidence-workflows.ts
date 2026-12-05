import { ProviderFailure, type CallContext } from '../ai/contracts';
import type { GenerationCredentialAuthority } from '../ai/generation-credential';
import type {
  GenerationPolicyGate,
  GenerationPolicyPort,
  RerankPolicyPort,
} from '../ai/generation-policy';
import type { RerankRuntimeProfiles } from '../ai/rerank-profile';
import { isDigest, type SearchResponse } from '../standalone/contracts';
import type { SearchStatus } from './status';
import type { RerankPort } from './controller';
import type { OptionalEvidencePreviewOwner } from './optional-evidence-preview-owner';
import type { ActiveEvidenceOperationOwner } from './active-evidence-operation-owner';
import type { GenerationTransitionOwner } from './generation-transition-owner';
import type { OptionalPolicyOperationOwner } from './optional-policy-operation-owner';
import type { ConfirmedEvidenceRunners } from './confirmed-evidence-dispatch';
import type {
  ActiveEvidenceOperation,
  BoundGenerationCredential,
  EvidenceRole,
  PendingEvidencePreview,
  RerankPreview,
  OptionalEvidenceState,
} from './optional-evidence-contracts';
import { preparedEvidencePreviewConfigurationCurrent } from './prepared-evidence-preview-owner';
import {
  optionalEvidenceConfirmationCurrent,
  optionalEvidenceProfileCurrent,
  optionalPolicyPreparationCurrent,
} from './optional-evidence-currentness';
import {
  optionalPolicyPreviewCurrent,
  evaluateOptionalPolicy,
} from './optional-evidence-policy-binding';
import { prepareOptionalEvidence } from './optional-evidence-prepare';
import { prepareOptionalPolicy } from './optional-policy-preparation';
import { confirmOptionalEvidence } from './optional-evidence-confirm';

type WorkflowSlots = Readonly<{
  previews: OptionalEvidencePreviewOwner;
  active: ActiveEvidenceOperationOwner<ActiveEvidenceOperation>;
  transitions: GenerationTransitionOwner;
  policyOperations: Pick<
    OptionalPolicyOperationOwner<PendingEvidencePreview, object>,
    'currentPreparation' | 'claimPreparation' | 'bindPreparation' | 'releasePreparation'
  >;
  profiles: RerankRuntimeProfiles;
}>;

type WorkflowPort = Readonly<{
  credential(): GenerationCredentialAuthority;
  policyGate(): GenerationPolicyGate;
  policies: Readonly<{
    generation(): GenerationPolicyPort | undefined;
    reranking(): RerankPolicyPort | undefined;
  }>;
  port(role: EvidenceRole): RerankPort | undefined;
  revision(): number;
  disposed(): boolean;
  enabled(): boolean;
  paused(): boolean;
  engineStatus(): Pick<SearchStatus, 'generationId' | 'attachmentCoverage'> | undefined;
  response(): SearchResponse | null;
  query(): string;
  sharedTransition(): boolean;
  roleRetirement(role: EvidenceRole): boolean;
  concreteAvailable(candidate: AbortController): boolean;
  viewCurrent(owner: object): boolean;
  nextSequence(): number;
  admitPolicy(role: EvidenceRole, owner: object): GenerationPolicyPort | RerankPolicyPort;
  prepareGenerationUnchecked(token: string, owner: object, publish: boolean): RerankPreview;
  publish(role: EvidenceRole, state: OptionalEvidenceState): void;
  emit(): void;
  cancel(role: EvidenceRole): void;
  runners(): ConfirmedEvidenceRunners;
}>;

/** Optional evidence composition over the existing exact slots and shared
 * credential/policy/profile authorities. No new lifetime or mutable state. */
export class OptionalEvidenceWorkflows {
  constructor(
    private readonly slots: WorkflowSlots,
    private readonly host: WorkflowPort,
  ) {}

  private readonly currentness = {
    preparation: () => this.slots.policyOperations.currentPreparation(),
    prepared: (role: EvidenceRole) => this.slots.previews.snapshot()[role],
    revision: () => this.host.revision(),
    sharedTransition: () => this.host.sharedTransition(),
    disposed: () => this.host.disposed(),
    enabled: () => this.host.enabled(),
    paused: () => this.host.paused(),
    credentialCurrent: (credential: BoundGenerationCredential) =>
      this.credentialCurrent(credential),
    configurationCurrent: (preview: RerankPreview) => this.configurationCurrent(preview),
    profileCurrent: (preview: RerankPreview) => this.profileCurrent(preview),
    policy: (role: EvidenceRole) => this.host.policies[role](),
    policyCurrent: (role: EvidenceRole, pending: PendingEvidencePreview) =>
      this.policyCurrent(role, pending),
    active: (role: EvidenceRole) => this.slots.active.current(role),
    transition: () => this.slots.transitions.current(),
    indexGeneration: () => this.host.engineStatus()?.generationId,
    responseGeneration: () => this.host.response()?.indexGenerationId,
  };

  configurationCurrent(preview: RerankPreview): boolean {
    return preparedEvidencePreviewConfigurationCurrent(preview, this.host.port(preview.role));
  }
  credentialCurrent(binding: BoundGenerationCredential): boolean {
    return (
      this.host.viewCurrent(binding.viewOwner) &&
      this.host.credential().current(binding.owner, binding.configuration, binding.stamp)
    );
  }
  policyCurrent(role: EvidenceRole, pending: PendingEvidencePreview): boolean {
    return optionalPolicyPreviewCurrent(role, pending, this.host.policies);
  }
  profileCurrent(preview: RerankPreview, checkConfig = true): boolean {
    return optionalEvidenceProfileCurrent(preview, checkConfig, {
      rerankPort: () => this.host.port('reranking'),
      admission: (config, scope) => this.slots.profiles.current(config, scope),
      revoke: () => this.slots.profiles.revoke(),
    });
  }
  private evaluate(
    preview: RerankPreview,
    context: CallContext,
    credential: BoundGenerationCredential,
    current: () => boolean,
  ) {
    return evaluateOptionalPolicy(
      preview,
      context,
      credential,
      current,
      this.host.policyGate(),
      this.host.policies,
    );
  }
  preparePolicy(role: EvidenceRole, token: string, viewOwner: object): Promise<RerankPreview> {
    return prepareOptionalPolicy(role, token, viewOwner, this.slots.policyOperations, {
      admit: this.host.admitPolicy,
      prepare: (role, token, viewOwner) =>
        role === 'generation'
          ? this.host.prepareGenerationUnchecked(token, viewOwner, false)
          : this.prepare(role, token, viewOwner, false),
      prepared: this.currentness.prepared,
      owns: (preparation, pending, preview, policy, viewOwner) =>
        optionalPolicyPreparationCurrent(
          role,
          preparation,
          pending,
          preview,
          policy,
          viewOwner,
          this.currentness,
        ),
      evaluate: (preview, context, credential, current) =>
        this.evaluate(preview, context, credential, current),
      schedule: (role, pending, delay) => this.slots.previews.schedule(role, pending, delay),
      currentPreview: (role) => this.slots.previews.current(role),
      emit: this.host.emit,
      cancel: this.host.cancel,
    });
  }
  prepare(
    role: EvidenceRole,
    token?: string,
    viewOwner: object = this.slots.transitions.view(),
    publish = true,
  ): RerankPreview {
    return prepareOptionalEvidence(role, token, viewOwner, publish, {
      transitions: this.slots.transitions,
      credential: this.host.credential(),
      admit: (role) => this.admit(role, 'NOT_READY'),
      clear: (role) => this.slots.previews.clear(role),
      port: this.host.port,
      revokeProfile: () => this.slots.profiles.revoke(),
      response: this.host.response,
      requireLexicalEvidence: (role, scopeId, response) =>
        this.requireLexicalEvidence(role, scopeId, response),
      query: this.host.query,
      rerankAdmission: (config, scope) => this.slots.profiles.current(config, scope),
      revision: this.host.revision,
      sharedTransition: this.host.sharedTransition,
      viewCurrent: this.host.viewCurrent,
      nextSequence: this.host.nextSequence,
      claim: (role, pending) => this.slots.previews.claim(role, pending),
      schedule: (role, pending, delay) => this.slots.previews.schedule(role, pending, delay),
      prepared: this.currentness.prepared,
      disposed: this.host.disposed,
      active: this.currentness.active,
      publishNotReady: (code) =>
        this.host.publish('reranking', { phase: 'error', error: code, hits: [] }),
      emit: this.host.emit,
    });
  }
  private requireLexicalEvidence(
    role: EvidenceRole,
    scopeId: string | undefined,
    response: SearchResponse | null,
  ): void {
    if (
      this.host.disposed() ||
      !this.host.enabled() ||
      this.host.paused() ||
      this.slots.active.current(role) ||
      !isDigest(scopeId) ||
      !this.host.query().trim() ||
      !response ||
      response.status !== 'ok' ||
      response.executedMode !== 'lexical' ||
      !response.hits.length ||
      !this.lexicalSourceCurrent(response)
    )
      throw new ProviderFailure('NOT_READY');
  }
  private lexicalSourceCurrent(response: SearchResponse): boolean {
    return (
      this.host.engineStatus()?.attachmentCoverage === undefined &&
      !response.hits.some((hit) =>
        hit.sourceLocators.some((loc) => loc.locatorKind !== 'markdown'),
      ) &&
      this.host.engineStatus()?.generationId === response.indexGenerationId
    );
  }
  private admit(role: EvidenceRole, failure: 'NOT_READY' | 'DISCLOSURE_DENIED'): void {
    if (this.host.credential().exclusiveBusy) throw new ProviderFailure('BUSY');
    if (this.host.sharedTransition() || this.host.roleRetirement(role))
      throw new ProviderFailure(failure);
  }
  confirm(
    role: EvidenceRole,
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    token?: string,
  ): Promise<void> {
    return confirmOptionalEvidence(role, preview, classification, token, {
      admit: () => this.admit(role, 'DISCLOSURE_DENIED'),
      prepared: () => this.currentness.prepared(role),
      currentPreview: () => this.slots.previews.current(role, false),
      transitions: this.slots.transitions,
      consume: () => {
        this.slots.previews.clear(role, true);
      },
      credential: this.host.credential(),
      port: () => this.host.port(role),
      policy: () => this.currentness.policy(role),
      active: this.slots.active,
      current: (approved, pending, credential, port, policy, transition, operation) =>
        optionalEvidenceConfirmationCurrent(
          role,
          approved,
          pending,
          credential,
          port,
          policy,
          transition,
          operation,
          this.currentness,
        ),
      rerankAdmission: (config, scope) => this.slots.profiles.current(config, scope),
      admitOperation: (approved, abort) => this.admitOperation(role, approved, abort),
      publish: (state) => this.host.publish(role, state),
      emit: this.host.emit,
      evaluate: (preview, context, credential, current) =>
        this.evaluate(preview, context, credential, current),
      runners: this.host.runners(),
      revisionCurrent: (revision) => this.host.revision() === revision && !this.host.disposed(),
    });
  }
  private admitOperation(
    role: EvidenceRole,
    approved: RerankPreview,
    abort: AbortController,
  ): void {
    if (
      this.host.sharedTransition() ||
      this.host.revision() !== approved.revision ||
      this.slots.active.current(role) ||
      this.host.roleRetirement(role)
    )
      throw new ProviderFailure('CANCELLED');
    if (!this.host.concreteAvailable(abort)) throw new ProviderFailure('BUSY');
  }
}
