import { ProviderFailure } from '../ai/contracts';
import type { GenerationPolicyPort, RerankPolicyPort } from '../ai/generation-policy';
import type { GenerationTransitionOwner } from './generation-transition-owner';
import type { PreparationIdentity } from './optional-policy-preparation';
import type {
  ActiveEvidenceOperation,
  EvidenceRole,
  PendingEvidencePreview,
  RerankPreview,
} from './optional-evidence-contracts';

type RoleAdmissionPort = Readonly<{
  disposed(): boolean;
  policy(role: EvidenceRole): GenerationPolicyPort | RerankPolicyPort | undefined;
  preparation(): PreparationIdentity | undefined;
  prepared(role: EvidenceRole): PendingEvidencePreview | undefined;
  active(role: EvidenceRole): ActiveEvidenceOperation | undefined;
  scopedBusy(): boolean;
  previewReading(): boolean;
  policyBusy(): boolean;
  exclusiveBusy(): boolean;
  sharedTransition(): boolean;
  roleRetirement(role: EvidenceRole): boolean;
  concreteAvailable(): boolean;
  prepare(role: EvidenceRole, token?: string, viewOwner?: object, publish?: boolean): RerankPreview;
  preparePolicy(role: EvidenceRole, token: string, viewOwner: object): Promise<RerankPreview>;
  confirm(
    role: EvidenceRole,
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    token?: string,
  ): Promise<void>;
  cancel(role: EvidenceRole): void;
}>;

/** Optional role admission only; the existing slots and shared transaction
 * remain authoritative. Predicate calls are deliberately lazy. */
export class OptionalRoleAdmission {
  constructor(
    private readonly transitions: GenerationTransitionOwner,
    private readonly host: RoleAdmissionPort,
  ) {}
  prepareRerank(): RerankPreview {
    if (this.host.policy('reranking')) throw new ProviderFailure('NOT_READY');
    if (
      this.host.preparation()?.role === 'reranking' ||
      this.host.prepared('reranking')?.credential ||
      this.host.active('reranking')?.credential
    )
      throw new ProviderFailure('BUSY');
    return this.host.prepare('reranking');
  }
  createGenerationViewOwner(): object {
    return this.transitions.createView(this.host.disposed());
  }
  generationViewCurrent(owner: object): boolean {
    return this.transitions.viewCurrent(owner, this.host.disposed());
  }
  private ownsRoleView(role: EvidenceRole, owner: object): boolean {
    return (
      this.host.prepared(role)?.credential?.viewOwner === owner ||
      this.host.active(role)?.credential?.viewOwner === owner
    );
  }
  private ownsGenerationView(owner: object): boolean {
    return this.transitions.ownsView('generation', owner, (role, view) =>
      this.ownsRoleView(role, view),
    );
  }
  closeGenerationViewOwner(owner: object): void {
    this.transitions.closeView(owner, {
      owns: (role, view) => this.ownsRoleView(role, view),
      cancel: (role) => this.host.cancel(role),
    });
  }
  prepareGeneration(token: string, viewOwner: object = this.transitions.view()): RerankPreview {
    // The historical synchronous pilot cannot skip an admitted asynchronous
    // original-byte evaluation.
    if (this.host.policy('generation')) throw new ProviderFailure('NOT_READY');
    return this.prepareGenerationUnchecked(token, viewOwner);
  }
  /** The policy path is host-port-only and evaluates before returning a preview. */
  prepareGenerationWithPolicy(
    token: string,
    viewOwner: object = this.transitions.view(),
  ): Promise<RerankPreview> {
    return this.host.preparePolicy('generation', token, viewOwner);
  }
  prepareRerankWithPolicy(
    token: string,
    viewOwner: object = this.transitions.view(),
  ): Promise<RerankPreview> {
    return this.host.preparePolicy('reranking', token, viewOwner);
  }
  admitPolicyPreparation(
    role: EvidenceRole,
    viewOwner: object,
  ): GenerationPolicyPort | RerankPolicyPort {
    const policy = this.host.policy(role);
    if (!policy) throw new ProviderFailure('NOT_READY');
    if (this.policyPreparationBusy() || this.policyRoleBusy(role, viewOwner))
      throw new ProviderFailure('BUSY');
    if (
      !this.generationViewCurrent(viewOwner) ||
      this.host.sharedTransition() ||
      this.host.roleRetirement(role)
    )
      throw new ProviderFailure('NOT_READY');
    if (!this.host.concreteAvailable()) throw new ProviderFailure('BUSY');
    return policy;
  }
  private policyPreparationBusy(): boolean {
    return !!(
      this.host.exclusiveBusy() ||
      this.transitions.admissionActive() ||
      this.host.preparation() ||
      this.host.policyBusy() ||
      this.transitions.current() ||
      this.host.previewReading() ||
      this.host.scopedBusy()
    );
  }
  private policyRoleBusy(role: EvidenceRole, viewOwner: object): boolean {
    return !!(
      (role === 'reranking' &&
        (this.host.prepared('generation') ||
          this.host.active('generation') ||
          (this.host.prepared('reranking')?.credential &&
            this.host.prepared('reranking')?.credential?.viewOwner !== viewOwner))) ||
      (role === 'generation' &&
        (this.host.prepared('reranking')?.credential || this.host.active('reranking')?.credential))
    );
  }
  prepareGenerationUnchecked(token: string, viewOwner: object, publish = true): RerankPreview {
    if (!this.generationViewCurrent(viewOwner)) throw new ProviderFailure('NOT_READY');
    if (
      this.host.scopedBusy() ||
      this.transitions.current() ||
      this.host.previewReading() ||
      this.host.preparation()?.role === 'reranking' ||
      this.host.prepared('reranking')?.credential ||
      this.host.active('reranking')?.credential ||
      (this.host.prepared('generation') && !this.ownsGenerationView(viewOwner))
    )
      throw new ProviderFailure('BUSY');
    return this.transitions.duringAdmission(() =>
      this.host.prepare('generation', token, viewOwner, publish),
    );
  }
  cancelRerank(): void {
    this.host.cancel('reranking');
  }
  cancelGeneration(viewOwner?: object): void {
    if (
      viewOwner === undefined ||
      (this.generationViewCurrent(viewOwner) && this.ownsGenerationView(viewOwner))
    )
      this.host.cancel('generation');
  }
  rerankConfirmed(
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    token: string,
  ): Promise<void> {
    if (this.host.policy('reranking') || this.host.prepared('reranking')?.credential)
      return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    return this.host.confirm('reranking', preview, classification, token);
  }
  rerankConfirmedWithPolicy(
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    viewOwner: object = this.transitions.view(),
  ): Promise<void> {
    if (
      this.transitions.admissionActive() ||
      this.transitions.current() ||
      this.host.previewReading() ||
      this.host.preparation() ||
      this.host.policyBusy() ||
      this.host.scopedBusy()
    )
      return Promise.reject(new ProviderFailure('BUSY'));
    const pending = this.host.prepared('reranking');
    if (
      !pending?.preview.policy ||
      !pending.credential ||
      pending.credential.viewOwner !== viewOwner ||
      !this.generationViewCurrent(viewOwner) ||
      preview.credentialStamp?.hostId !== pending.credential.stamp.hostId
    )
      return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    return this.transitions.duringAdmission(() =>
      this.host.confirm('reranking', preview, classification),
    );
  }
  generationConfirmed(
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    viewOwner: object = this.transitions.view(),
  ): Promise<void> {
    if (this.generationConfirmationBusy()) return Promise.reject(new ProviderFailure('BUSY'));
    const binding = this.host.prepared('generation')?.credential;
    // Foreign host/view attempts do not consume another owner's pending consent.
    if (this.host.policy('generation') && !this.host.prepared('generation')?.preview.policy)
      return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    if (
      !this.generationViewCurrent(viewOwner) ||
      !binding ||
      binding.viewOwner !== viewOwner ||
      preview?.credentialStamp?.hostId !== binding.stamp.hostId
    )
      return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    return this.transitions.duringAdmission(() =>
      this.host.confirm('generation', preview, classification),
    );
  }
  private generationConfirmationBusy(): boolean {
    return !!(
      this.host.scopedBusy() ||
      this.transitions.current() ||
      this.host.previewReading() ||
      this.host.preparation() ||
      this.host.policyBusy()
    );
  }
}
