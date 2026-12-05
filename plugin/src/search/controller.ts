import {
  ControllerRetirementExecutor,
  MAX_SOURCE_RETIREMENT_OBLIGATIONS,
} from './controller-retirement-executor';
import { SharedRetirementTransaction } from './shared-retirement-transaction';
import { SourceRetirementWorkflow } from './source-retirement-workflow';
import { BasicSearchWorkflow } from './basic-search-workflow';
import { GraphPresentationWorkflow, type GraphAdmission } from './graph-presentation-workflow';
import { RetainedSessionWorkflow } from './retained-session-workflow';
import { OptionalEvidenceWorkflows } from './optional-evidence-workflows';
import { OptionalEvidenceRevocation } from './optional-evidence-revocation';
import { OptionalRoleAdmission } from './optional-role-admission';
import { RetainedGenerationWorkflow } from './retained-generation-workflow';
import { EvidenceGenerator, type GeneratedEvidenceClaim } from '../ai/generation-evidence';
import { EvidenceReranker } from '../ai/rerank-evidence';
import { RerankRuntimeProfiles } from '../ai/rerank-profile';
import { type Classification } from '../ai/disclosure';
import {
  GenerationCredentialAuthority,
  type GenerationCredentialStamp,
} from '../ai/generation-credential';
import {
  GenerationPolicyGate,
  type GenerationPolicyPort,
  type RerankPolicyPort,
} from '../ai/generation-policy';
import {
  type ProviderPreference,
  type AiOperationStatus,
  type CredentialResolver,
} from '../ai/contracts';
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import {
  isRecord,
  StandaloneError,
  BOUNDS,
  type SearchRequest,
  type SearchResponse,
  type Predicate,
  type EvidenceHit,
  type SearchMetadata,
} from '../standalone/contracts';
import type { LocalGraphResult } from '../standalone/graph-retrieval';
import type { NavigationAuthority } from './navigation';
import {
  diagnostics,
  evidenceOperationSnapshot,
  safeCode,
  statusSnapshot,
  uiSnapshot,
  type SearchStatus,
  type UiState,
} from './status';
import { assistantResponse, parseAssistantOutput, type AssistantSearchResponse } from './assistant-response';
import { ObserverDispatcher, type ObserverChannel } from './observer-dispatcher';
import { BasicRequestOwner } from './basic-request-owner';
import { GraphOperationOwner } from './graph-operation-owner';
import { RetainedChatSessionStore } from './retained-chat-session-owner';
import { ScopedChatOwner, type ScopedTurnAdmission } from './scoped-chat-owner';
import { SourceAuthority, type SourceRevisionSeal } from './source-authority';
import {
  RetirementPinLedger,
  type RetirementPin,
  type RetirementPinInspection,
} from './retirement-ledger';
import {
  RetirementPublication,
  type RetirementTarget,
} from './retirement-publication';
import { OptionalEvidencePreviewOwner } from './optional-evidence-preview-owner';
import { ActiveEvidenceOperationOwner } from './active-evidence-operation-owner';
import { OptionalPolicyOperationOwner } from './optional-policy-operation-owner';
import {
  GenerationTransitionOwner,
  type GenerationTransition,
} from './generation-transition-owner';
import {
  type RetainedChatClassificationDraft,
  type RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';

export type {
  RetainedChatClassificationDraft,
  RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';

import { failure, type ApiResult } from './controller-result';
export type { ApiError, ApiResult } from './controller-result';
import { parseSearch } from './search-input';
export { parseSearch, propertyInput } from './search-input';
type RetirementObligation = RetirementPin<EvidenceRole>;
type RetirementPinState = RetirementPinInspection<EvidenceRole>;
export type { SourceRevisionSeal } from './source-authority';
import {
  type EvidenceRole,
  type RerankPreview,
  type OptionalEvidenceState,
  type ActiveEvidenceOperation,
  type PendingEvidencePreview,
} from './optional-evidence-contracts';
export { EVIDENCE_PREVIEW_TTL_MS, type RerankPreview } from './optional-evidence-contracts';
import {
  type Engine,
  type ScopedRetrievalTurn,
  type RetainedChatSessionOwner,
  type RetainedChatTurnOwner,
  type RetainedScopedRetrievalTurn,
  type RetainedScopedView,
  type CompletedChatTurn,
  type RetainedScopedTurn,
  type ActiveScopedRetrieval,
} from './retained-chat-contracts';
export type {
  ScopedRetrievalTurn,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
  RetainedScopedRetrievalTurn,
  RetainedScopedView,
  CompletedChatTurn,
} from './retained-chat-contracts';
export type RerankPort = {
  config(): ProviderPreference; scopeId(): string | undefined; verify(hit: EvidenceHit): Promise<void>;
};
export type { GenerationState, RerankState, UiState } from './status';
export class SearchController {
  private engine?: Engine;
  private enabled = true;
  private paused = false;
  private error: string | null = null;
  private get disposed(): boolean {
    return this.sharedRetirement.disposed;
  }
  private get terminalRetired(): boolean {
    return this.sharedRetirement.terminalRetired;
  }
  private readonly basic = new BasicRequestOwner();
  private readonly basicSearch = new BasicSearchWorkflow(this.basic, {
    admit: () => this.admitBasicSearch(),
    reset: (state, reserve) => this.resetSharedState(state, reserve),
    ownsRevision: (revision) => this.ownsRevision(revision),
    emit: () => this.emit(),
    pumpAllowed: () => this.basicPumpAllowed(),
    engine: () => this.engine,
    revision: () => this.revision,
    disposed: () => this.disposed,
    enabled: () => this.enabled,
    observeSource: () => this.observeSourceScope(),
    publish: (state) => {
      this.state = state;
      this.emit();
    },
    response: () => this.state.response,
    navigationTransition: () => this.basicNavigationTransition(),
    navigate: (...args) => this.navigate(...args),
    message: (error) => this.message(error),
  });
  private get revision(): number {
    return this.basic.currentRevision;
  }
  private get lastQuery(): string {
    return this.basic.query;
  }
  private sequence = 0;
  private readonly evidencePreviews = new OptionalEvidencePreviewOwner({
    observeSource: () => this.observeSourceScope(),
    preparation: () => this.generationPolicyPreparation,
    notificationVersion: () => this.notificationVersion,
    profileCurrent: (preview, checkConfig) =>
      this.optionalWorkflows.profileCurrent(preview, checkConfig),
    configurationCurrent: (preview) => this.optionalWorkflows.configurationCurrent(preview),
    credentialCurrent: (credential) => this.optionalWorkflows.credentialCurrent(credential),
    policyCurrent: (role, pending) => this.optionalWorkflows.policyCurrent(role, pending),
    disposed: () => this.disposed,
    revokeCredential: (owner) => this.generationCredential.revoke(owner),
    retirePreparation: (role, pending, owner, shared) => {
      this.enqueueRetirement({
        kind: shared ? 'evidence' : 'role',
        role,
        revision: pending.preview.revision,
        owner,
        attempted: false,
        run: () => owner.abort(),
      });
    },
    publishExpired: (role) => {
      this.publishEvidenceState(role, { phase: 'error', error: 'CANCELLED', hits: [] });
      this.retireRoleAbort(role, undefined, false);
      this.notifyExpiry();
    },
  });
  /** Defensive observation retained for focused internal characterization probes. */
  private get prepared(): Readonly<Partial<Record<EvidenceRole, PendingEvidencePreview>>> {
    return this.evidencePreviews.snapshot();
  }
  private get previewTimers() {
    return this.evidencePreviews.timers();
  }
  private readonly activeEvidence = new ActiveEvidenceOperationOwner<ActiveEvidenceOperation>();
  // This is deliberately not a caller-visible handle. Only this host can cancel,
  // retire, or publish a scoped retrieval turn.
  private get scopedRetrieval(): ActiveScopedRetrieval | undefined {
    return this.scopedChat.current;
  }
  /** Graph presentation is a separate, host-owned result channel. It never
   * becomes lexical UI state or AI evidence. */
  private readonly graph = new GraphOperationOwner<Engine>();
  private readonly graphPresentation = new GraphPresentationWorkflow(this.graph, {
    admit: () => this.admitGraph(),
    reset: (state, reserve) => this.resetSharedState(state, reserve),
    ownsRevision: (revision) => this.ownsRevision(revision),
    revision: () => this.revision,
    sourceRevision: () => this.sourceRevision,
    engine: () => this.engine,
    disposed: () => this.disposed,
    authorityAvailable: () =>
      !this.runtimeSettingsChanging &&
      !this.publication.sharedResetDepth &&
      !this.publication.revokingSharedAuthority &&
      !this.sharedAuthorityFault &&
      this.enabled &&
      !this.paused,
    sharedTransition: () => this.sharedAuthorityTransition(),
    emit: () => this.emit(),
    invalidate: () => this.invalidate(),
    drain: () => this.drainRetirements(),
    reservePublication: () => this.reserveRetirementPublication(),
    navigate: (hit, authority) => this.navigate(hit, authority),
    enqueueAbort: (owner, revision) => {
      this.enqueueRetirement({
        kind: 'evidence',
        revision,
        owner,
        attempted: false,
        run: () => owner.abort(),
      });
    },
  });
  // Object identity is host-local: a cloned or foreign session never matches.
  private readonly retainedSessions = new RetainedChatSessionStore();
  // Both workflows use the same session store, dynamic configuration and exact retirement port.
  private readonly scopedLifecyclePort = {
    sessions: this.retainedSessions,
    sourceRevision: () => this.sourceRevision,
    generationPort: () => this.generationPort,
    retire: (operation: ActiveScopedRetrieval, code: string) =>
      this.retireScopedRetrieval(operation, code),
    releaseRetired: () => this.releaseRetiredScopedRetrieval(),
  };
  private readonly retainedGeneration = new RetainedGenerationWorkflow({
    ...this.scopedLifecyclePort,
    selectedPolicy: () => this.selectedGenerationPolicy(),
    policyGate: () => this.generationPolicyGate,
    credential: () => this.generationCredential,
    generator: () => this.generator,
    resolver: () => this.credentialResolver,
    engine: () => this.engine,
    revision: () => this.revision,
    disposed: () => this.disposed,
    ownedTurn: (session, owner) => this.retainedSession.ownedRetainedTurn(session, owner),
    nextSequence: () => ++this.sequence,
  });
  private readonly scopedChat = new ScopedChatOwner({
    ...this.scopedLifecyclePort,
    compatible: (entry, scope, config) =>
      this.retainedGeneration.historyCompatible(entry, scope, config),
    revisions: () => ({ revision: this.revision, sourceRevision: this.sourceRevision }),
    admit: (retained) => this.admitScopedTurn(retained),
    turnCurrent: (operation, engine, retained) =>
      this.scopedTurnCurrent(operation, engine, retained),
    historyCurrent: (operation, engine, port) => this.scopedHistoryCurrent(operation, engine, port),
    revokeCredential: (owner) => this.generationCredential.revoke(owner),
    enqueueAbort: (operation) => {
      this.enqueueRetirement({
        kind: 'evidence',
        revision: operation.revision,
        owner: operation.abort,
        attempted: false,
        run: () => operation.abort.abort(),
      });
    },
  });
  private readonly retainedSession = new RetainedSessionWorkflow(
    this.retainedSessions,
    this.scopedChat,
    {
      disposed: () => this.disposed,
      enabled: () => this.enabled,
      paused: () => this.paused,
      observeSource: () => this.observeSourceScope(),
      revision: () => this.revision,
      sourceRevision: () => this.sourceRevision,
      engine: () => this.engine,
      generationPort: () => this.generationPort,
      sharedTransition: () => this.sharedAuthorityTransition(),
      historyBusy: () =>
        !this.embeddingAdmissionAvailable() ||
        this.basic.isActive ||
        this.basic.hasPending ||
        !this.concreteAdmissionAvailable(),
      retire: this.scopedLifecyclePort.retire,
      releaseRetired: this.scopedLifecyclePort.releaseRetired,
      navigate: (hit, authority) => this.navigate(hit, authority),
    },
  );
  private readonly generationTransitions = new GenerationTransitionOwner();
  private readonly optionalAdmission = new OptionalRoleAdmission(this.generationTransitions, {
    disposed: () => this.disposed,
    policy: (role) =>
      role === 'generation' ? this.selectedGenerationPolicy() : this.selectedRerankPolicy(),
    preparation: () => this.generationPolicyPreparation,
    prepared: (role) => this.prepared[role],
    active: (role) => this.activeEvidence.current(role),
    scopedBusy: () => !!this.scopedRetrieval,
    previewReading: () => this.generationPreviewReading,
    policyBusy: () => this.generationPolicyGate.busy,
    exclusiveBusy: () => this.generationCredential.exclusiveBusy,
    sharedTransition: () => this.sharedAuthorityTransition(),
    roleRetirement: (role) => !!this.roleRetirement(role),
    concreteAvailable: () => this.concreteAdmissionAvailable(),
    prepare: (role, token, viewOwner, publish) =>
      this.optionalWorkflows.prepare(role, token, viewOwner, publish),
    preparePolicy: (role, token, viewOwner) =>
      this.optionalWorkflows.preparePolicy(role, token, viewOwner),
    confirm: (role, preview, classification, token) =>
      this.optionalWorkflows.confirm(role, preview, classification, token),
    cancel: (role) => this.cancelEvidence(role),
  });
  private get generationTransition(): GenerationTransition | undefined {
    return this.generationTransitions.current();
  }
  private get generationPreviewReading(): boolean {
    return this.evidencePreviews.reading;
  }
  private readonly generationPolicyGate:GenerationPolicyGate;
  private readonly optionalPolicyOperations = new OptionalPolicyOperationOwner<
    PendingEvidencePreview,
    { abort: AbortController; seal: SourceRevisionSeal; engine: Engine }
  >();
  private get generationPolicyPreparation() {
    return this.optionalPolicyOperations.currentPreparation();
  }
  private get defaultGenerationView(): object {
    return this.generationTransitions.view();
  }
  private readonly generationCredential: GenerationCredentialAuthority;
  private readonly generator = new EvidenceGenerator();
  private readonly reranker = new EvidenceReranker();
  private readonly rerankProfiles = new RerankRuntimeProfiles(()=>this.invalidateRerankProfile());
  private readonly optionalWorkflows = new OptionalEvidenceWorkflows(
    {
      previews: this.evidencePreviews,
      active: this.activeEvidence,
      transitions: this.generationTransitions,
      policyOperations: this.optionalPolicyOperations,
      profiles: this.rerankProfiles,
    },
    {
      credential: () => this.generationCredential,
      policyGate: () => this.generationPolicyGate,
      policies: {
        generation: () => this.selectedGenerationPolicy(),
        reranking: () => this.selectedRerankPolicy(),
      },
      port: (role) => this.port(role),
      revision: () => this.revision,
      disposed: () => this.disposed,
      enabled: () => this.enabled,
      paused: () => this.paused,
      engineStatus: () => this.engine?.status(),
      response: () => this.state.response,
      query: () => this.lastQuery,
      sharedTransition: () => this.sharedAuthorityTransition(),
      roleRetirement: (role) => !!this.roleRetirement(role),
      concreteAvailable: (candidate) => this.concreteAdmissionAvailable(candidate),
      viewCurrent: (owner) => this.generationViewCurrent(owner),
      nextSequence: () => ++this.sequence,
      admitPolicy: (role, owner) => this.optionalAdmission.admitPolicyPreparation(role, owner),
      prepareGenerationUnchecked: (token, owner, publish) =>
        this.optionalAdmission.prepareGenerationUnchecked(token, owner, publish),
      publish: (role, state) => this.publishEvidenceState(role, state),
      emit: () => this.emitEvidence(),
      cancel: (role) => this.cancelEvidence(role),
      runners: () => ({ reranking: this.reranker, generation: this.generator }),
    },
  );
  private readonly evidenceRevocation = new OptionalEvidenceRevocation(
    this.evidencePreviews,
    this.activeEvidence,
    this.generationTransitions,
    {
      credential: () => this.generationCredential,
      disposed: () => this.disposed,
      revision: () => this.revision,
      ownsRevision: (revision) => this.ownsRevision(revision),
      notifying: () => this.notifying,
      state: (role) => this.state[role === 'reranking' ? 'rerank' : 'generation'],
      publish: (role, state) => this.publishEvidenceState(role, state),
      retiring: (role) => !!this.roleRetirement(role),
      retireRole: (role, active, explicit) => this.retireRoleAbort(role, active, explicit),
      enqueueShared: (role, active) => {
        const owner = active.abort;
        this.enqueueRetirement({
          kind: 'evidence',
          role,
          revision: active.revision,
          owner,
          attempted: false,
          run: () => owner.abort(),
        });
      },
    },
  );
  private readonly observers: ObserverDispatcher;
  private get notifying(): boolean {
    return this.observers.notifying;
  }
  private get runtimeSettingsChanging(): boolean {
    return this.sharedRetirement.runtimeSettingsChanging;
  }
  private readonly retirement = new RetirementPinLedger<EvidenceRole>();
  /** One shared synchronous owner retains the host callback and publication cut. */
  private readonly publication = new RetirementPublication({
    state: () => ({
      disposed: this.disposed,
      terminalReady:
        this.terminalRetired && !!this.observers.lifecycleFinal && !this.terminalRetirementBusy(),
      retirementRunning: this.retirement.running,
      sourceRetirementRunning: this.retirement.sourceRunning,
      basicRetirementPending: this.basicRetirementPending,
      sharedAuthorityFault: this.sharedAuthorityFault,
      notifying: this.notifying,
    }),
    revokeSharedAuthority: () => this.revokeSharedAuthority?.(),
    reservePublication: (revoking) => {
      this.observers.cancelExpiry();
      if (!revoking) this.observers.resetWaveIfIdle();
      this.queueLifecycle();
      this.observers.incrementVersion();
    },
    recoverFromHookFailure: () => {
      this.retirement.latchSharedHookFault();
      if (!this.disposed) {
        this.basic.rejectPending(failure('INTERNAL_FAILURE'));
        this.resetSharedState(
          { phase: 'error', message: 'INTERNAL_FAILURE', response: null },
          undefined,
          true,
        );
      }
      this.queueLifecycle();
      this.observers.incrementVersion();
      console.warn('SEARCH_AUTHORITY_REVOKE_FAILED');
    },
    clearSharedHookFault: () => this.retirement.clearSharedHookFault(),
    drainNotifications: (continueWave) => this.drainNotifications(continueWave),
    failRetirement: () => this.failRetirement(),
  });
  private readonly source = new SourceAuthority(
    {
      engine: () => this.engine,
      disposed: () => this.disposed,
      externalRetirementPending: () =>
        this.retirement.sourceRunning ||
        this.retirement.some((item) => item.kind === 'source') ||
        this.retirement.overflow,
      sourceRetirementRunning: () => this.retirement.running || this.retirement.sourceRunning,
      authorityCurrent: () => !this.sharedRetirementTransition() && !this.retirement.running,
      captureAllowed: () => !this.sharedAuthorityTransition() && !this.retirement.running,
      invalidate: () => this.invalidateSource([]),
      markOverflow: () => {
        this.retirement.markOverflow();
      },
      retireSealEffects: () => this.revokeLocalPolicyPreview(),
      emit: () => this.emit(),
      failRetirement: () => this.failRetirement(),
    },
    MAX_SOURCE_RETIREMENT_OBLIGATIONS,
  );
  private readonly retirementExecutor = new ControllerRetirementExecutor(this.retirement, {
    collectConcreteOwners: (owners) => {
      this.graph.addCurrentAbortOwner(owners);
      for (const owner of [
        this.scopedRetrieval?.abort,
        this.localPolicyPreview?.abort,
        this.generationPolicyPreparation?.abort,
        this.prepared.generation?.policyAbort,
        this.prepared.reranking?.policyAbort,
      ])
        if (owner) owners.add(owner);
      this.activeEvidence.addAbortOwners(owners);
    },
    disposed: () => this.disposed,
    terminalRetired: () => this.terminalRetired,
    notifying: () => this.notifying,
    revokingSharedAuthority: () => this.publication.revokingSharedAuthority,
    markOverflow: () => this.source.markOverflow(),
    notifyRole: () => this.emitEvidence(),
    settled: () => this.sharedRetirement.afterWave(),
    completePublication: () => this.publication.complete(),
  });
  private readonly sharedRetirement = new SharedRetirementTransaction(
    this.basic,
    this.source,
    this.retirement,
    this.publication,
    {
      deliveringLifecycle: () => this.deliveringLifecycle,
      hasLifecyclePending: () => this.observers.hasLifecyclePending,
      notifying: () => this.notifying,
      clearHistory: () => this.clearAllRetainedHistory(),
      revokeLocalPreview: () => this.revokeLocalPolicyPreview(),
      publishState: (state) => {
        this.state = state;
      },
      revokeGraph: () => this.graphPresentation.revokeGraphOperation(),
      revokeScoped: () => this.revokeScopedRetrieval(),
      cutEvidence: () => this.evidenceRevocation.cutShared(),
      drain: () => this.drainRetirements(),
      releaseRetiredScoped: () => this.releaseRetiredScopedRetrieval(),
      revokeProfile: () => this.rerankProfiles.revoke(),
      clearSessions: () => this.retainedSessions.clear(),
      sealCredential: () => this.generationCredential.seal(),
      detachEngine: () => {
        this.engine = undefined;
      },
      clearPreviews: () => {
        this.evidencePreviews.clear('reranking', false, true);
        this.evidencePreviews.clear('generation', false, true);
      },
      clearEvidenceObservers: () => this.observers.clearEvidence(),
    },
  );
  private readonly sourceRetirement = new SourceRetirementWorkflow(
    this.source,
    this.retirement,
    this.sharedRetirement,
    this.publication,
    this.retirementExecutor,
    () => this.revision,
    () => this.notifying,
  );
  /** One local preview owner; the engine retains the existing physical parser slot. */
  private get localPolicyPreview() {
    return this.optionalPolicyOperations.currentLocalPreview();
  }
  /** An asynchronous owner cannot be considered retired on dispatch alone.
   * A rejected drain is terminal-only; rebuild cannot prove process exit. */
  trackSourceDrain(work:Promise<void>):void {
    this.source.trackDrain(work);
  }
  private get sourceRevision(): number {
    return this.source.currentRevision;
  }
  private observeSourceScope(): boolean {
    return this.source.scopeCurrent();
  }
  private get explicitRetirementPending(): boolean {
    return this.sharedRetirement.explicitRetirementPending;
  }
  private get basicRetirementPending(): boolean {
    return this.sharedRetirement.basicRetirementPending;
  }
  private get sharedAuthorityFault(): boolean {
    return this.sharedRetirement.sharedAuthorityFault;
  }
  private get basicAuthorityFault(): boolean {
    return this.sharedRetirement.basicAuthorityFault;
  }
  /** Runtime application cannot hand over source owners while concrete
   * retirement work remains unresolved. Generic hook recovery is separate. */
  assertSourceRetirementSettled():void {
    if(this.explicitRetirementPending)throw new StandaloneError('INTERNAL_FAILURE');
  }
  /** Exact host handoff: the outer synchronous retirement wave has returned.
   * Wait for existing source-owned physical drains, not independent roles. */
  async drainSourceRetirement(): Promise<void> {
    const outcomes = await this.source.settleCurrentDrains();
    if (outcomes.some((result) => result.status === 'rejected'))
      throw new StandaloneError('INTERNAL_FAILURE');
    this.assertSourceRetirementSettled();
  }
  /** Advanced source authorization is independent of ordinary lexical revisions. */
  sourceAuthorityRevision(): number {
    return this.source.currentRevision;
  }
  /** Observational source identity for presentation only. This is not an
   * admission, read or disclosure grant; ordinary lexical publication can
   * close admission without changing the existing source identity. */
  sourceIdentityCurrent(revision: number): boolean {
    return this.source.identityCurrent(revision);
  }
  sourceAuthorityCurrent(revision: number): boolean {
    // Do not expose a fresh revision for admission inside synchronous
    // retirement, shared host callbacks or publication. The runtime
    // settings transaction retains its own independent gate.
    return this.source.authorityCurrent(revision);
  }
  /** Capture the existing revision only outside retirement and shared
   * transitions. This passive constituent is deliberately not an AbortSignal:
   * terminal logical retirement must not invoke arbitrary listeners. */
  captureSourceAuthority():SourceRevisionSeal|null {
    return this.source.capture();
  }
  /** Host-only read-only preview. No processing, disclosure or provider grant. */
  beginLocalPolicyPreview(): Readonly<{
    signal: AbortSignal;
    current(): boolean;
    release(): void;
  }> {
    const seal = this.captureSourceAuthority(),
      engine = this.engine;
    if (
      !seal ||
      seal.retired ||
      !engine ||
      !this.enabled ||
      this.paused ||
      this.localPolicyPreview ||
      !this.concreteAdmissionAvailable() ||
      this.sharedAuthorityTransition()
    )
      throw new StandaloneError('SOURCE_REJECTED');
    const owner = { abort: new AbortController(), seal, engine };
    if (!this.optionalPolicyOperations.claimLocalPreview(owner))
      throw new StandaloneError('SOURCE_REJECTED');
    const live = () =>
      this.localPolicyPreview === owner &&
      !owner.abort.signal.aborted &&
      !seal.retired &&
      this.engine === engine &&
      this.enabled &&
      !this.paused &&
      !this.disposed &&
      !this.runtimeSettingsChanging;
    return Object.freeze({
      signal: owner.abort.signal,
      current: () => live() && this.sourceAuthorityCurrent(seal.revision) && live(),
      release: () => {
        this.optionalPolicyOperations.releaseLocalPreview(owner);
      },
    });
  }
  private revokeLocalPolicyPreview(): void {
    const owner = this.localPolicyPreview;
    if (!owner) return;
    this.optionalPolicyOperations.releaseLocalPreview(owner);
    this.enqueueRetirement({
      kind: 'evidence',
      revision: this.revision,
      owner: owner.abort,
      attempted: false,
      run: () => owner.abort.abort(),
    });
  }
  cancelLocalPolicyPreview():void {
    if(!this.localPolicyPreview)return;
    this.revokeLocalPolicyPreview();
    this.drainRetirements();
  }
  private get deliveringLifecycle(): boolean {
    return this.observers.deliveringLifecycleNotification;
  }
  private get notificationVersion(): number {
    return this.observers.notificationVersion;
  }
  private state: UiState = { phase: 'idle', message: 'Enter a query to search original Markdown.', response: null };
  constructor(private readonly navigate: (hit: EvidenceHit, authority?: NavigationAuthority) => Promise<void>,
    private readonly advancedStatus?: () => AdvancedHealth,
    private readonly ingestionStatus?: () => IngestionStatus,
    private readonly rerankPort?: RerankPort, private readonly generationPort?: RerankPort,
    private readonly revokeSharedAuthority?: () => void,
    private readonly credentialResolver?: CredentialResolver,
    /** Explicit host-selected target path; unadmitted profiles fail closed. */
    private readonly generationPolicyPort?: GenerationPolicyPort,
    private readonly rerankPolicyPort?:RerankPolicyPort,
    credentialAuthority?:GenerationCredentialAuthority,policyGate?:GenerationPolicyGate) {
      this.generationCredential=credentialAuthority??new GenerationCredentialAuthority();
      this.generationPolicyGate=policyGate??new GenerationPolicyGate();
    this.observers = new ObserverDispatcher({
      disposed: () => this.disposed,
      revision: () => this.revision,
      canStartDrain: () =>
        !this.publication.revokingSharedAuthority &&
        !this.publication.sharedResetDepth &&
        !this.retirement.running &&
        !this.retirement.sourceRunning &&
        !this.sharedPublicationPending() &&
        !this.terminalPublicationBlocked(),
      canContinueDrain: () =>
        !this.sharedPublicationPending() && !this.terminalPublicationBlocked(),
      previewReading: () => this.generationPreviewReading,
      lifecycleCurrent: (revision, final) => this.revision === revision && this.disposed === final,
      evidenceCurrent: (revision) => !this.disposed && this.revision === revision,
      refreshPolicyPreviews: () => {
        for (const role of ['reranking', 'generation'] as const)
          if (this.prepared[role]?.preview.policy) this.currentPreview(role);
      },
      reportRejected: (reason) => console.warn('SEARCH_OBSERVER_REJECTED', reason),
      reportQuarantined: (reason) => console.warn('SEARCH_OBSERVER_QUARANTINED', reason),
      settled: () => this.settleNotifications(),
      pump: () => {
        void this.pump();
      },
    });
  }
  attach(engine: Engine): void {
    if (this.disposed) return;
    const replaced = this.engine !== undefined && this.engine !== engine;
    this.engine = engine; this.error = null;
    if (replaced) this.invalidate(); else this.emit();
  }
  configure(enabled: boolean, paused: boolean, error: string | null = null): void {
    if (this.disposed) return;
    this.enabled = enabled; this.paused = paused; this.error = safeCode(error); this.invalidate();
  }
  detach(): void { if (this.disposed) return; this.engine = undefined; this.rerankProfiles.revoke(); this.invalidate(); }
  status(): SearchStatus {
    const failed = !this.disposed && this.basicAuthorityFault;
    const engine = this.engine?.status();
    return statusSnapshot(failed && engine ? {...engine,status:'failed',generationId:null,error:'INTERNAL_FAILURE'} : engine,
      !this.disposed && this.enabled, this.paused, failed ? 'INTERNAL_FAILURE' : this.error,
      this.advancedStatus?.(), this.ingestionStatus?.());
  }
  snapshot(): UiState {
    if (!this.observeSourceScope()) return uiSnapshot(this.state, false);
    this.rerankProfiles.checkLifetime();
    this.currentPreview('reranking');
    this.currentPreview('generation');
    const sourceCurrent = this.observeSourceScope();
    return uiSnapshot(this.state, sourceCurrent);
  }
  /** No query, passages, source IDs, grants or tokens cross this metadata boundary. */
  evidenceOperationStatus(role: EvidenceRole): AiOperationStatus {
    // Terminal publication is a closed logical snapshot, not cleanup proof.
    if (this.disposed)
      return evidenceOperationSnapshot({
        disposed: true,
        pending: false,
        retired: false,
        busy: false,
        state: undefined,
      });
    if (role === 'reranking') this.rerankProfiles.checkLifetime();
    const pending = this.currentPreview(role);
    const state = role === 'reranking' ? this.state.rerank : this.state.generation;
    const retired = !!this.roleRetirement(role);
    const busy =
      !retired &&
      !pending &&
      (state?.phase === 'running' ||
        this.generationPolicyPreparation?.role === role ||
        (this.generationPolicyGate.busy && role === 'generation'));
    return evidenceOperationSnapshot({ disposed: false, pending: !!pending, retired, busy, state });
  }
  subscribe(listener: () => void): () => void {
    return this.addObserver('lifecycle', listener);
  }
  // Role-local evidence transitions must not invalidate the independent dense machine.
  subscribeEvidence(listener: () => void): () => void {
    return this.addObserver('evidence', listener);
  }
  private addObserver(channel: ObserverChannel, listener: () => void): () => void {
    return this.observers.subscribe(channel, listener, this.publication.revokingSharedAuthority);
  }
  private emitEvidence(): void {
    this.observers.emitEvidence();
  }
  private drainNotifications(continueWave = false): void {
    this.observers.drain(continueWave);
  }
  private settleNotifications(): void {
    if (this.publication.settleNotifications(this.terminalPublicationBlocked())) {
      this.observers.clearPending();
      if (this.disposed) this.observers.clearMembership();
    }
  }
  // Polling/rendering may discover expiry while a listener is already executing.
  // Commit cancellation now; join the active notification wave or defer to
  // a single microtask when expiry is discovered outside evidence delivery.
  private notifyExpiry(): void {
    if (this.disposed) return;
    if (this.publication.revokingSharedAuthority) {
      this.emitEvidence();
      return;
    }
    this.observers.notifyExpiry();
  }
  private queueLifecycle(): void {
    this.observers.queueLifecycle();
  }
  private terminalRetirementBusy(): boolean {
    return this.sharedRetirement.terminalRetirementBusy();
  }
  private sharedPublicationPending(): boolean {
    return this.publication.pending;
  }
  private terminalPublicationBlocked(): boolean {
    return this.sharedRetirement.terminalPublicationBlocked();
  }
  private reserveRetirementPublication(): void {
    this.publication.reserve();
  }
  private emit(final = false, retireHost?: RetirementTarget, requireRetirement = false): void {
    this.sharedRetirement.emit(final, retireHost, requireRetirement);
  }
  /** Host admission stays closed through shared revocation and lifecycle delivery,
   * never through independent evidence-only notifications. */
  embeddingAdmissionAvailable(): boolean {
    return (
      !this.sharedAuthorityTransition() &&
      !this.generationTransitions.admissionActive() &&
      !this.generationTransition &&
      !this.generationPreviewReading &&
      !this.generationPolicyPreparation &&
      !this.generationPolicyGate.busy &&
      !this.generationCredential.exclusiveBusy &&
      !this.scopedRetrieval &&
      !this.graph.currentInFlight() &&
      !this.prepared.generation &&
      !this.prepared.reranking &&
      !this.activeEvidence.generation &&
      !this.activeEvidence.reranking
    );
  }
  private sharedRetirementTransition(fault = this.sharedAuthorityFault): boolean {
    return this.sharedRetirement.sharedRetirementTransition(fault);
  }
  sharedAuthorityTransition(): boolean {
    return this.sharedRetirement.sharedAuthorityTransition();
  }
  basicNavigationTransition(): boolean {
    return this.sharedRetirement.basicNavigationTransition();
  }
  beginRuntimeSettingsChange(
    retire: RetirementTarget | undefined,
    revokeRerankProfile: boolean,
  ): void {
    this.sharedRetirement.beginRuntimeSettingsChange(retire, revokeRerankProfile);
  }
  endRuntimeSettingsChange(): void {
    this.sharedRetirement.endRuntimeSettingsChange();
  }
  invalidate(): void {
    this.sharedRetirement.invalidate();
  }
  invalidateSource(obligations: readonly (() => void)[]): void {
    this.sourceRetirement.invalidateSource(obligations);
  }
  /** Existing focused owner-count probes observe the exact derived set. */
  private concreteOwners(): Set<AbortController> {
    return this.retirementExecutor.concreteOwners();
  }
  private concreteAdmissionAvailable(candidate?: AbortController): boolean {
    return this.retirementExecutor.concreteAdmissionAvailable(candidate);
  }
  private enqueueRetirement(obligation: RetirementObligation): boolean {
    return this.retirementExecutor.enqueueRetirement(obligation);
  }
  private drainRetirements(): void {
    this.retirementExecutor.drainRetirements();
  }
  private resetSharedState(
    state: UiState,
    reserve?: (revision: number) => void,
    invalidateHistory = false,
  ): number {
    return this.sharedRetirement.resetSharedState(state, reserve, invalidateHistory);
  }
  private failRetirement(): void {
    this.sharedRetirement.failRetirement();
  }
  private ownsRevision(revision: number): boolean {
    return this.sharedRetirement.ownsRevision(revision);
  }
  private invalidateState(
    invalidateHistory = false,
    final = false,
    retireHost?: RetirementTarget,
    requireRetirement = false,
  ): void {
    this.sharedRetirement.invalidateState(invalidateHistory, final, retireHost, requireRetirement);
  }
  message(error: string): void {
    this.sharedRetirement.message(error);
  }
  search(input: unknown): Promise<ApiResult<SearchResponse>> {
    return this.basicSearch.search(input);
  }
  private admitBasicSearch(): string | undefined {
    if (this.disposed || !this.enabled) return 'DISABLED';
    if (this.runtimeSettingsChanging) return 'SUPERSEDED';
    if (this.basicRetirementPending) return 'INTERNAL_FAILURE';
    if (this.sharedAuthorityFault && this.publication.pendingHostRetirement && this.notifying)
      return 'INTERNAL_FAILURE';
    if (!this.engine) return this.error ?? 'INDEX_UNAVAILABLE';
    if (this.publication.sharedResetDepth && this.sharedAuthorityFault) return 'INTERNAL_FAILURE';
    return undefined;
  }
  graphSearch(input: unknown, presentationOwner?: object): Promise<ApiResult<LocalGraphResult>> {
    return this.graphPresentation.graphSearch(input, presentationOwner);
  }
  private admitGraph(): GraphAdmission {
    if (this.disposed || !this.enabled) return { code: 'DISABLED' };
    if (this.paused) return { code: 'PAUSED' };
    if (this.explicitRetirementPending) return { code: 'INTERNAL_FAILURE' };
    if (this.sharedAuthorityTransition() || this.notifying || this.retirement.running)
      return { code: 'SUPERSEDED' };
    const engine = this.engine;
    if (!engine?.captureLocalGraph) return { code: this.error ?? 'GRAPH_UNAVAILABLE' };
    if (
      this.basic.isActive ||
      this.basic.hasPending ||
      this.scopedRetrieval ||
      !this.concreteAdmissionAvailable()
    )
      return { code: 'BUSY' };
    return { engine };
  }
  retireGraphPresentation(owner: object): void {
    this.graphPresentation.retireGraphPresentation(owner);
  }
  graphSnapshot(): LocalGraphResult | null {
    return this.graphPresentation.graphSnapshot();
  }
  graphResultCurrent(expected: LocalGraphResult): boolean {
    return this.graphPresentation.graphResultCurrent(expected);
  }
  openGraphEvidence(
    expected: LocalGraphResult,
    index: number,
    step?: number,
    anchor?: number,
  ): Promise<ApiResult<null>> {
    return this.graphPresentation.openGraphEvidence(expected, index, step, anchor);
  }
  /**
   * Host-only retrieval capability. Cancellation is tied to this exact turn;
   * neither a lease nor generation/disclosure permission leaves the controller.
   */
  startScopedChatRetrieval(selector: unknown, input: unknown): ScopedRetrievalTurn {
    return this.scopedChat.start(selector, input);
  }
  openRetainedChatSession(): RetainedChatSessionOwner {
    return this.retainedSession.openRetainedChatSession();
  }
  closeRetainedChatSession(session: RetainedChatSessionOwner): void {
    this.retainedSession.closeRetainedChatSession(session);
  }
  startRetainedChatTurn(
    session: RetainedChatSessionOwner,
    selector: unknown,
    input: unknown,
    priorQuestionIds: unknown = [],
  ): RetainedScopedRetrievalTurn {
    return this.retainedSession.startRetainedChatTurn(session, selector, input, priorQuestionIds);
  }
  retainedChatTurnCurrent(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): boolean {
    return this.retainedSession.retainedChatTurnCurrent(session, owner);
  }
  cancelRetainedChatTurn(session: RetainedChatSessionOwner, owner: RetainedChatTurnOwner): void {
    this.retainedSession.cancelRetainedChatTurn(session, owner);
  }
  readRetainedChatHistory(
    session: RetainedChatSessionOwner,
  ): readonly Pick<CompletedChatTurn, 'id' | 'questionDigest' | 'completedAt'>[] {
    return this.retainedSession.readRetainedChatHistory(session);
  }
  readVerifiedRetainedChatHistory(
    session: RetainedChatSessionOwner,
  ): Promise<ApiResult<readonly CompletedChatTurn[]>> {
    return this.retainedSession.readVerifiedRetainedChatHistory(session);
  }
  openRetainedChatCitation(
    session: RetainedChatSessionOwner,
    turnId: string,
    claimIndex: number,
    citationIndex: number,
  ): Promise<ApiResult<null>> {
    return this.retainedSession.openRetainedChatCitation(
      session,
      turnId,
      claimIndex,
      citationIndex,
    );
  }
  private scopedHistoryCurrent(
    operation: ActiveScopedRetrieval,
    engine: Engine,
    port: RerankPort,
  ): boolean {
    return (
      !this.sharedAuthorityTransition() &&
      this.enabled &&
      !this.paused &&
      this.engine === engine &&
      this.generationPort === port &&
      this.revision === operation.revision &&
      this.sourceRevision === operation.sourceRevision
    );
  }
  private clearAllRetainedHistory(): void {
    this.retainedSessions.clearAllHistory();
  }
  private selectedGenerationPolicy():GenerationPolicyPort|undefined {
    const port=this.generationPolicyPort;
    return port&&(port.selected?.()??true)?port:undefined;
  }
  private selectedRerankPolicy():RerankPolicyPort|undefined {
    const port=this.rerankPolicyPort;return port&&(port.selected?.()??true)?port:undefined;
  }
  createRetainedChatClassificationDraft(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    stamp: GenerationCredentialStamp,
  ): RetainedChatClassificationDraft {
    return this.retainedGeneration.createRetainedChatClassificationDraft(session, owner, stamp);
  }
  attestRetainedChatClassification(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
    itemId: string,
    classification: Classification | 'blocked',
  ): RetainedChatClassificationDraft {
    return this.retainedGeneration.attestRetainedChatClassification(
      session,
      owner,
      draft,
      itemId,
      classification,
    );
  }
  prepareRetainedChatGeneration(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
  ): Promise<RetainedChatGenerationPreview> {
    return this.retainedGeneration.prepareRetainedChatGeneration(session, owner, draft);
  }
  confirmRetainedChatGeneration(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    preview: RetainedChatGenerationPreview,
  ): Promise<ApiResult<readonly GeneratedEvidenceClaim[]>> {
    return this.retainedGeneration.confirmRetainedChatGeneration(session, owner, preview);
  }
  bindRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    token: string,
  ): Promise<GenerationCredentialStamp> {
    return this.retainedGeneration.bindRetainedGenerationCredential(session, owner, token);
  }
  resolveRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): Promise<GenerationCredentialStamp> {
    return this.retainedGeneration.resolveRetainedGenerationCredential(session, owner);
  }
  clearRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): void {
    this.retainedGeneration.clearRetainedGenerationCredential(session, owner);
  }
  /** Local-only read. A non-cancellable verification occupies the same physical
   * slot until it settles; cancellation settles the caller without transferring
   * the lease or allowing a new turn to bypass the drain. */
  readRetainedChatTurn(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): Promise<ApiResult<RetainedScopedView>> {
    return this.retainedSession.readRetainedChatTurn(session, owner);
  }
  private admitScopedTurn(retained: RetainedScopedTurn | undefined): ScopedTurnAdmission {
    if (this.disposed || !this.enabled) return { code: 'DISABLED' };
    if (retained && !this.retainedSessions.has(retained.session)) return { code: 'SUPERSEDED' };
    if (this.paused) return { code: 'PAUSED' };
    if (this.runtimeSettingsChanging || this.sharedRetirementTransition())
      return { code: 'SUPERSEDED' };
    // Preserve the physical-slot BUSY result during an ordinary standalone drain.
    if (this.retirement.running) return { code: 'BUSY' };
    const engine = this.engine;
    if (!engine?.captureChatScope) return { code: 'CAPABILITY_UNAVAILABLE' };
    if (this.scopedAdmissionBusy()) return { code: 'BUSY' };
    return { engine };
  }
  private scopedAdmissionBusy(): boolean {
    return !!(
      this.generationCredential.exclusiveBusy ||
      this.generationTransitions.admissionActive() ||
      this.generationPolicyPreparation ||
      this.generationPolicyGate.busy ||
      this.prepared.generation ||
      this.activeEvidence.generation ||
      this.prepared.reranking?.credential ||
      this.activeEvidence.reranking?.credential ||
      this.scopedRetrieval ||
      this.graph.currentInFlight() ||
      this.basic.isActive ||
      this.basic.hasPending ||
      !this.concreteAdmissionAvailable()
    );
  }
  private scopedTurnCurrent(
    operation: ActiveScopedRetrieval,
    engine: Engine,
    retained: RetainedScopedTurn | undefined,
  ): boolean {
    return (
      !this.disposed &&
      this.enabled &&
      !this.paused &&
      this.revision === operation.revision &&
      this.sourceRevision === operation.sourceRevision &&
      this.engine === engine &&
      (!retained || this.retainedSessions.has(retained.session)) &&
      !this.sharedAuthorityTransition()
    );
  }
  private releaseRetiredScopedRetrieval(): void {
    this.scopedChat.releaseRetired(this.retirement.running);
  }
  private retireScopedRetrieval(operation: ActiveScopedRetrieval, code: string): void {
    if (this.scopedChat.revoke(operation, code)) this.drainRetirements();
  }
  private revokeScopedRetrieval(operation = this.scopedRetrieval, code = 'SUPERSEDED'): void {
    this.scopedChat.revoke(operation, code);
  }
  private pump(): Promise<void> {
    return this.basicSearch.pump();
  }
  private basicPumpAllowed(): boolean {
    return !(
      this.notifying ||
      this.runtimeSettingsChanging ||
      this.publication.sharedResetDepth ||
      this.retirement.running ||
      this.publication.revokingSharedAuthority ||
      this.observers.hasLifecyclePending ||
      this.basicAuthorityFault ||
      this.basic.isActive ||
      !this.basic.hasPending
    );
  }
  private port(role: EvidenceRole): RerankPort | undefined {
    return role === 'reranking' ? this.rerankPort : this.generationPort;
  }
  prepareRerank(): RerankPreview {
    return this.optionalAdmission.prepareRerank();
  }
  createGenerationViewOwner(): object {
    return this.optionalAdmission.createGenerationViewOwner();
  }
  private generationViewCurrent(owner: object): boolean {
    return this.optionalAdmission.generationViewCurrent(owner);
  }
  closeGenerationViewOwner(owner: object): void {
    this.optionalAdmission.closeGenerationViewOwner(owner);
  }
  prepareGeneration(token: string, viewOwner: object = this.defaultGenerationView): RerankPreview {
    return this.optionalAdmission.prepareGeneration(token, viewOwner);
  }
  async prepareGenerationWithPolicy(
    token: string,
    viewOwner: object = this.defaultGenerationView,
  ): Promise<RerankPreview> {
    return this.optionalAdmission.prepareGenerationWithPolicy(token, viewOwner);
  }
  async prepareRerankWithPolicy(
    token: string,
    viewOwner: object = this.defaultGenerationView,
  ): Promise<RerankPreview> {
    return this.optionalAdmission.prepareRerankWithPolicy(token, viewOwner);
  }
  /** Settings changes revoke admission itself, not just pending consent. */
  revokeRerankProfile(): void { this.rerankProfiles.revoke(); }
  private invalidateRerankProfile(): void {
    if (this.evidenceRevocation.cancel('reranking')) this.notifyExpiry();
  }
  private currentPreview(role: EvidenceRole, checkConfig = true): PendingEvidencePreview | undefined {
    return this.evidencePreviews.current(role, checkConfig);
  }
  isEvidencePreviewCurrent(role: EvidenceRole, sequence: number, viewOwner?: object): boolean {
    return this.evidencePreviews.isCurrent(role, sequence, viewOwner);
  }
  private publishEvidenceState(role: EvidenceRole, state: OptionalEvidenceState): void {
    const key = role === 'reranking' ? 'rerank' : 'generation';
    this.state = { ...this.state, [key]: state };
  }
  private roleRetirement(role: EvidenceRole): RetirementPinState | undefined {
    return this.retirementExecutor.roleRetirement(role);
  }
  private retireRoleAbort(
    role: EvidenceRole,
    active: ActiveEvidenceOperation | undefined,
    explicit: boolean,
  ): void {
    this.retirementExecutor.retireRoleAbort(role, active, explicit);
  }
  private cancelEvidence(role: EvidenceRole): void {
    if (this.evidenceRevocation.cancel(role, true)) this.emitEvidence();
  }
  cancelRerank(): void {
    this.optionalAdmission.cancelRerank();
  }
  cancelGeneration(viewOwner?: object): void {
    this.optionalAdmission.cancelGeneration(viewOwner);
  }
  rerankConfirmed(
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    token: string,
  ): Promise<void> {
    return this.optionalAdmission.rerankConfirmed(preview, classification, token);
  }
  rerankConfirmedWithPolicy(
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    viewOwner: object = this.defaultGenerationView,
  ): Promise<void> {
    return this.optionalAdmission.rerankConfirmedWithPolicy(preview, classification, viewOwner);
  }
  generationConfirmed(
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    viewOwner: object = this.defaultGenerationView,
  ): Promise<void> {
    return this.optionalAdmission.generationConfirmed(preview, classification, viewOwner);
  }
  open(index: number, expected?: EvidenceHit): Promise<ApiResult<null>> {
    return this.basicSearch.open(index, expected);
  }
  openRelatedCard(
    index: number,
    cardIndex: number,
    expected?: EvidenceHit,
  ): Promise<ApiResult<null>> {
    return this.basicSearch.openRelatedCard(index, cardIndex, expected);
  }
  control(
    action: 'pause' | 'cancel' | 'resume' | 'rebuild',
    retireHost?: RetirementTarget,
  ): ApiResult<{ cancelled: boolean | null }> {
    if (this.disposed) return failure('DISABLED');
    if (
      this.publication.sharedResetDepth ||
      this.retirement.running ||
      this.publication.revokingSharedAuthority
    )
      return failure('SUPERSEDED');
    const recovery = this.recoverControlRetirement(action);
    if (recovery) return failure(recovery);
    if (this.runtimeSettingsChanging) return failure('SUPERSEDED');
    if (!this.enabled || !this.engine) return failure('DISABLED');
    if (this.sharedAuthorityFault && this.publication.pendingHostRetirement && this.notifying)
      return failure('INTERNAL_FAILURE');
    const engine = this.engine,
      revision = this.revision + 1;
    try {
      this.invalidateState(true, false, retireHost, true);
    } catch {
      return failure('INTERNAL_FAILURE');
    }
    // The initial shared invalidation is synchronous. Do not execute a stale
    // control command after an observer supersedes its revision or detaches.
    if (!this.controlCurrent(engine, revision)) return failure('SUPERSEDED');
    if (this.sharedAuthorityFault) return failure('INTERNAL_FAILURE');
    try {
      const pause = action === 'pause' || action === 'cancel';
      const cancelled = pause ? engine.cancel() : (engine[action](), null);
      if (!this.controlCurrent(engine, revision)) return failure('SUPERSEDED');
      this.paused = pause;
      this.emit();
      if (!this.controlCurrent(engine, revision)) return failure('SUPERSEDED');
      return { apiVersion: 1, ok: true, value: { cancelled } };
    } catch {
      return failure('INTERNAL_FAILURE');
    }
  }
  private recoverControlRetirement(
    action: 'pause' | 'cancel' | 'resume' | 'rebuild',
  ): string | undefined {
    return this.sourceRetirement.recoverControlRetirement(action);
  }
  private controlCurrent(engine: Engine, revision: number): boolean {
    return !this.disposed && this.revision === revision && this.engine === engine;
  }
  /** Commit terminal logical authority before any physical teardown. */
  sealTerminal(): void {
    this.sharedRetirement.sealTerminal();
  }
  dispose(): void {
    this.sharedRetirement.dispose();
  }
}
/** Stable in-process API. No listener, IPC transport, or external runtime. */
export class StandaloneApi {
  readonly apiVersion = 1;
  constructor(private readonly controller: SearchController) {}
  async request(input: unknown): Promise<ApiResult<SearchStatus | SearchResponse | LocalGraphResult | AssistantSearchResponse | string>> {
    try {
      if (!isRecord(input)) return failure('INVALID_REQUEST');
      if (input.apiVersion !== 1) return failure('API_VERSION_UNSUPPORTED');
      if (typeof input.operation !== 'string' || !['status','search','assistant-search','graph-search','diagnostics'].includes(input.operation)) return failure('INVALID_REQUEST');
      const allowed = input.operation === 'assistant-search' ? ['apiVersion','operation','request','output'] : input.operation === 'search' || input.operation === 'graph-search' ? ['apiVersion','operation','request'] : ['apiVersion','operation'];
      if (Object.keys(input).some(k => !allowed.includes(k))) return failure('INVALID_REQUEST');
      if (input.operation === 'search') return await this.controller.search(input.request);
      if (input.operation === 'assistant-search') {
        const request=parseSearch(input.request), output=parseAssistantOutput(input.output);
        if (request.requestedMode!=='lexical') return failure('CAPABILITY_UNAVAILABLE');
        const result=await this.controller.search(request);
        if(!result.ok) return result;
        try { return {apiVersion:1,ok:true,value:assistantResponse(request,result.value,this.controller.status(),output)}; }
        catch(error) { return failure(error instanceof StandaloneError ? error.code : 'INTERNAL_FAILURE'); }
      }
      if (input.operation === 'graph-search') return await this.controller.graphSearch(input.request);
      const status = this.controller.status();
      return { apiVersion: 1, ok: true, value: input.operation === 'status' ? status : diagnostics(status) };
    } catch { return failure('INVALID_REQUEST'); }
  }
}
export function uiRequest(query: string, limit: number, predicates: Predicate[] = [],
  matchMode: 'literal' | 'terms' = 'literal', metadata?: SearchMetadata): SearchRequest {
  if (Buffer.byteLength(query) > BOUNDS.queryBytes) throw new StandaloneError('INVALID_REQUEST');
  return parseSearch({ protocolVersion: 2, requestId: 'ui', query, limit, predicates,
    requestedMode: 'lexical', matchMode, ...(metadata ? { metadata } : {}) });
}
