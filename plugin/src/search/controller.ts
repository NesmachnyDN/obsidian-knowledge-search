import { retainedPolicyInput } from './retained-generation-projection';
import {
  createRetainedDraft,
  attestRetainedDraft,
  type RetainedDraftPort,
} from './retained-generation-draft';
import {
  prepareRetainedGeneration,
  type RetainedPreparationPort,
} from './retained-generation-prepare';
import { confirmRetainedGeneration } from './retained-generation-confirm';
import { bindRetainedCredential } from './retained-credential-workflow';
import { prepareCompletedTurn } from './retained-history-publication';
import os from 'node:os';
import { EvidenceGenerator, type GeneratedEvidenceClaim } from '../ai/generation-evidence';
import { EvidenceReranker } from '../ai/rerank-evidence';
import { pilotConfig } from '../ai/loopback-rerank';
import { bindActiveDeadline, remainingOperationMs, deadlineFailure, cancelActiveDeadline } from '../ai/active-deadline';
import { RerankRuntimeProfiles, type RerankAdmission } from '../ai/rerank-profile';
import { configDigest, type Classification } from '../ai/disclosure';
import {
  GenerationCredentialAuthority,
  type GenerationCredentialStamp,
} from '../ai/generation-credential';
import {
  GenerationPolicyGate,
  generationPolicyPayload,
  generationPolicySourceDigest,
  uniquePolicySources,
  type GenerationPolicyBinding,
  type GenerationHistoryScope,
  type GenerationPolicyPort,
  type RerankPolicyPort,
  type ProcessingPolicyInput,
} from '../ai/generation-policy';
import {
  ProviderFailure,
  type ProviderConfig,
  type ProviderPreference,
  type AiOperationStatus,
  type CallContext,
  type CredentialResolver,
} from '../ai/contracts';
import { hash, isDigest } from '../standalone/contracts';
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import { isRecord, StandaloneError, validateRequest, validProperty, BOUNDS,
  type SearchRequest, type SearchResponse, type Predicate, type EvidenceHit, type SearchMetadata } from '../standalone/contracts';
import type { ChatScopeLease } from '../standalone/engine';
import type { GraphExcerpt, LocalGraphResult } from '../standalone/graph-retrieval';
import { parseGraphQuery } from '../standalone/graph-expansion';
import {
  parseScopeSelector,
  type ScopeSelector,
  type ScopedSearch,
  type ScopeSnapshot,
} from '../standalone/chat-scope';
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
import { GraphOperationOwner, type GraphOperation } from './graph-operation-owner';
import { RetainedChatSessionStore, type RetainedChatSession } from './retained-chat-session-owner';
import { verifyRetainedHistory } from './retained-history-verification';
import { ScopedOperationLifecycle, ScopedRetrievalSlot } from './scoped-retrieval-owner';
import { SourceAuthority, type SourceRevisionSeal } from './source-authority';
import {
  RetirementPinLedger,
  type RetirementPin,
  type RetirementPinInspection,
} from './retirement-ledger';
import {
  RetirementPublication,
  RetirementPublicationUnavailable,
  type RetirementTarget,
} from './retirement-publication';
import { EvidencePreviewExpiryOwner } from './evidence-preview-expiry-owner';
import { ActiveEvidenceOperationOwner } from './active-evidence-operation-owner';
import {
  PreparedEvidencePreviewOwner,
  preparedEvidencePreviewConfigurationCurrent,
  type PreparedEvidenceRole,
} from './prepared-evidence-preview-owner';
import { OptionalPolicyOperationOwner } from './optional-policy-operation-owner';
import {
  GenerationTransitionOwner,
  type GenerationTransition,
} from './generation-transition-owner';
import { dispatchConfirmedEvidence } from './confirmed-evidence-dispatch';
import {
  RetainedGenerationLifecycle,
  type RetainedChatClassificationDraft,
  type RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';

export type {
  RetainedChatClassificationDraft,
  RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';

import { failure, chatFailure, type ApiResult } from './controller-result';
export type { ApiError, ApiResult } from './controller-result';
export function parseSearch(value: unknown): SearchRequest {
  validateRequest(value);
  // Nested predicates also reject unknown keys and oversized serialized values.
  let bytes = Buffer.byteLength(value.query);
  const count = (v: unknown): void => {
    bytes += typeof v === 'string' ? Buffer.byteLength(v) : 32;
    if (bytes > 16384) throw new StandaloneError('INVALID_REQUEST');
  };
  for (const path of value.scope ?? []) count(path);
  for (const folder of value.folders ?? []) count(folder);
  for (const format of value.formats ?? []) count(format);
  if (value.range) {
    count(value.range.sourceId); count(value.range.sourceSha256);
    for (const offset of [value.range.byteStart,value.range.byteEnd,value.range.charStart,value.range.charEnd]) count(offset);
  }
  if (value.metadata?.tag !== undefined) count(value.metadata.tag);
  if (value.metadata?.linkTarget !== undefined) count(value.metadata.linkTarget);
  if (typeof value.requestedMode !== 'string' || value.predicates?.some(p =>
    typeof p.valueType !== 'string' || typeof p.operator !== 'string'
    || Object.keys(p).some(k => !['key','valueType','value','operator'].includes(k))))
    throw new StandaloneError('INVALID_REQUEST');
  for (const p of value.predicates ?? []) {
    count(p.key);
    if (Array.isArray(p.value)) p.value.forEach(count); else count(p.value);
  }
  return structuredClone(value);
}
export function propertyInput(key: string, valueType: string, operator: string, raw: string): Predicate {
  if (Buffer.byteLength(raw) > 4096) throw new StandaloneError('INVALID_REQUEST');
  let value: unknown;
  try { value = valueType === 'string' || valueType === 'date' ? raw : JSON.parse(raw); }
  catch { throw new StandaloneError('INVALID_REQUEST'); }
  const predicate = { key, valueType, operator, value };
  if (!validProperty(predicate, true)) throw new StandaloneError('INVALID_REQUEST');
  return predicate as Predicate;
}
type RetirementObligation = RetirementPin<EvidenceRole>;
type RetirementPinState = RetirementPinInspection<EvidenceRole>;
// One shared controller owns admission; obligations do not confer authority.
// A bounded overflow is terminal-only: never silently discard freshness work.
const MAX_SOURCE_RETIREMENT_OBLIGATIONS = 4096;
// An admission budget, not a guessed maximum of reachable slot combinations.
// Count distinct concrete owners in existing slots and retirement pins before
// admitting a new one. Source events never consume concrete reservations.
const MAX_CONCRETE_RETIREMENT_OWNERS = 8;
export type { SourceRevisionSeal } from './source-authority';
type EvidenceRole = PreparedEvidenceRole;
export const EVIDENCE_PREVIEW_TTL_MS = 300_000;
export type RerankPreview = { role: EvidenceRole; sequence: number; revision: number; expiresUnixMs: number; config: ProviderConfig; scopeId: string; query: string; hits: EvidenceHit[]; runtimeProfileBinding?: string; runtimeProfileDigest?: string; credentialStamp?:GenerationCredentialStamp; policy?:GenerationPolicyBinding };
// Internal elapsed-time deadlines are never taken from the returned preview.
type BoundGenerationCredential = {owner:object;viewOwner:object;configuration:string;stamp:GenerationCredentialStamp};
type ActiveEvidenceOperation = { abort: AbortController; context: CallContext; revision: number; credential?:BoundGenerationCredential };
type PendingEvidencePreview = { preview: RerankPreview; monotonicStartedMs: number; bootStartedSeconds: number; credential?:BoundGenerationCredential; policyContext?:CallContext;policyAbort?:AbortController; policyPort?:GenerationPolicyPort|RerankPolicyPort };
import {
  SCOPED_RETRIEVAL_TIMEOUT_MS,
  MAX_CHAT_SESSIONS,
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
  private disposed = false;
  private terminalRetired = false;
  private readonly basic = new BasicRequestOwner();
  private get revision(): number {
    return this.basic.currentRevision;
  }
  private get lastQuery(): string {
    return this.basic.query;
  }
  private sequence = 0;
  private readonly preparedEvidence = new PreparedEvidencePreviewOwner<PendingEvidencePreview>();
  /** Defensive observation retained for focused internal characterization probes. */
  private get prepared(): Readonly<Partial<Record<EvidenceRole, PendingEvidencePreview>>> {
    return this.preparedEvidence.snapshot();
  }
  private claimPrepared(role: EvidenceRole, pending: PendingEvidencePreview): void {
    if (!this.preparedEvidence.claim(role, pending)) throw new ProviderFailure('BUSY');
  }
  private readonly previewExpiry = new EvidencePreviewExpiryOwner<
    EvidenceRole,
    PendingEvidencePreview
  >((role, pending) => this.expirePreview(role, pending));
  private get previewTimers() {
    return this.previewExpiry.snapshot();
  }
  private readonly activeEvidence = new ActiveEvidenceOperationOwner<ActiveEvidenceOperation>();
  // This is deliberately not a caller-visible handle. Only this host can cancel,
  // retire, or publish a scoped retrieval turn.
  private readonly scopedSlot = new ScopedRetrievalSlot<ActiveScopedRetrieval>();
  private get scopedRetrieval(): ActiveScopedRetrieval | undefined {
    return this.scopedSlot.current;
  }
  /** Graph presentation is a separate, host-owned result channel. It never
   * becomes lexical UI state or AI evidence. */
  private readonly graph = new GraphOperationOwner<Engine>();
  // Object identity is host-local: a cloned or foreign session never matches.
  private readonly retainedSessions = new RetainedChatSessionStore();
  private generationAdmissionDepth = 0;
  private readonly generationTransitions = new GenerationTransitionOwner();
  private get generationTransition(): GenerationTransition | undefined {
    return this.generationTransitions.current();
  }
  private generationPreviewReading = false;
  private readonly generationPolicyGate:GenerationPolicyGate;
  private readonly optionalPolicyOperations = new OptionalPolicyOperationOwner<
    PendingEvidencePreview,
    { abort: AbortController; seal: SourceRevisionSeal; engine: Engine }
  >();
  private get generationPolicyPreparation() {
    return this.optionalPolicyOperations.currentPreparation();
  }
  private readonly defaultGenerationView = Object.freeze({});
  private readonly generationViews = new WeakSet<object>();
  private readonly generationCredential: GenerationCredentialAuthority;
  private readonly generator = new EvidenceGenerator();
  private readonly reranker = new EvidenceReranker();
  private readonly rerankProfiles = new RerankRuntimeProfiles(()=>this.invalidateRerankProfile());
  private readonly observers: ObserverDispatcher;
  private get notifying(): boolean {
    return this.observers.notifying;
  }
  private runtimeSettingsChanging = false;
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
  /** One local preview owner; the engine retains the existing physical parser slot. */
  private get localPolicyPreview() {
    return this.optionalPolicyOperations.currentLocalPreview();
  }
  /** An asynchronous owner cannot be considered retired on dispatch alone.
   * A rejected drain is terminal-only; rebuild cannot prove process exit. */
  trackSourceDrain(work:Promise<void>):void {
    this.source.trackDrain(work);
  }
  private get sourceRetirementPending(): boolean {
    return this.source.retirementPending;
  }
  private get sourceRevision(): number {
    return this.source.currentRevision;
  }
  private observeSourceScope(): boolean {
    return this.source.scopeCurrent();
  }
  // Only Graph/scoped revocation enqueues role-less evidence with an exact
  // abort owner. A completed failed attempt retains its pin and all physical
  // claims, but does not itself invalidate the current immutable Basic read.
  private independentBasicPin(item: RetirementPinState): boolean {
    return item.kind === 'evidence' && !item.role && !!item.owner && item.attempted && !!item.failed && !item.running;
  }
  private retirementPending(forBasic = false): boolean {
    return (
      this.sourceRetirementPending ||
      this.retirement.some(
        (item) =>
          item.kind !== 'source' &&
          !item.role &&
          (item.failed || !this.retirement.running) &&
          (!forBasic || !this.independentBasicPin(item)),
      )
    );
  }
  private get explicitRetirementPending(): boolean { return this.retirementPending(); }
  private get basicRetirementPending(): boolean { return this.retirementPending(true); }
  // Shared-wave origin determines explicit recovery, not failure domain.
  private get sharedOptionalRetirementPending(): boolean {
    return this.retirement.some((item) => item.kind === 'evidence' && !!item.role && !!item.failed);
  }
  private get sharedAuthorityFault(): boolean {
    return this.retirement.sharedHookFault || this.explicitRetirementPending;
  }
  private get basicAuthorityFault(): boolean {
    return this.retirement.sharedHookFault || this.basicRetirementPending;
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
  private advanceSourceAuthority():number {
    return this.source.advance();
  }
  private markRetirementOverflow():void {
    this.source.markOverflow();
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
    return (
      this.publication.sharedResetDepth > 0 ||
      this.retirement.running ||
      this.retirement.sourceRunning ||
      this.retirement.some((item) => !!item.running)
    );
  }
  private sharedPublicationPending(): boolean {
    return this.publication.pending;
  }
  private terminalPublicationBlocked(): boolean {
    return (
      this.disposed &&
      (!this.terminalRetired || !this.publication.hookOwned || this.terminalRetirementBusy())
    );
  }
  /** Reserve publication without executing callbacks. Every deferred shared
   * transition owns the same hook reservation, including ordinary resets. */
  private reserveRetirementPublication(): void {
    this.publication.reserve();
  }
  private emit(final = false, retireHost?: RetirementTarget, requireRetirement = false): void {
    if (this.disposed && !final) return;
    if (!this.disposed && this.basicRetirementPending && !this.retirement.running && !this.retirement.sourceRunning)
      this.failRetirement();
    try {
      this.publication.request(retireHost, requireRetirement);
    } catch (error) {
      if (error instanceof RetirementPublicationUnavailable)
        throw new StandaloneError('INTERNAL_FAILURE');
      throw error;
    }
  }
  /** Single synchronous completion boundary. A reservation is consumed by
   * its hook, never by an observer or a caller-specific source-promotion bit.
   * Role-local retirement can independently notify; terminal delivery waits
   * for every running concrete owner. A logical seal alone cannot publish. */
  private completeRetirementPublication(retireHost?: RetirementTarget, requireRetirement = false): void {
    this.publication.complete(retireHost, requireRetirement);
  }
  /** Host admission stays closed through shared revocation and lifecycle delivery,
   * never through independent evidence-only notifications. */
  embeddingAdmissionAvailable(): boolean {
    return (
      !this.sharedAuthorityTransition() &&
      !this.generationAdmissionDepth &&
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
    return (
      this.disposed ||
      fault ||
      this.publication.sharedResetDepth > 0 ||
      this.publication.revokingSharedAuthority ||
      this.deliveringLifecycle ||
      this.observers.hasLifecyclePending
    );
  }
  sharedAuthorityTransition(): boolean {
    return this.runtimeSettingsChanging || this.retirement.running || this.sharedRetirementTransition();
  }
  /** Only the ordinary lexical result route may ignore a detached optional pin. */
  basicNavigationTransition(): boolean {
    return this.runtimeSettingsChanging || this.retirement.running || this.sharedRetirementTransition(this.basicAuthorityFault);
  }
  /** Fence admission before observers or persistence can yield. Failed retirement
   * remains latched independently of the settings transaction's lifetime. */
  beginRuntimeSettingsChange(retire: RetirementTarget | undefined, revokeRerankProfile: boolean): void {
    if (
      this.disposed ||
      this.explicitRetirementPending ||
      this.retirement.running ||
      this.publication.revokingSharedAuthority ||
      (this.sharedAuthorityFault && this.notifying)
    )
      throw new StandaloneError('INTERNAL_FAILURE');
    this.runtimeSettingsChanging = true;
    this.advanceSourceAuthority();
    this.resetSharedState({phase:'idle',message:'Results cleared; search to verify current sources.',response:null},undefined,true);
    if (this.disposed) return;
    if (revokeRerankProfile) this.rerankProfiles.revoke();
    this.emit(false, retire, true);
    if (this.explicitRetirementPending) throw new StandaloneError('INTERNAL_FAILURE');
  }
  endRuntimeSettingsChange(): void { this.runtimeSettingsChanging = false; }
  invalidate(): void { if (!this.disposed) this.invalidateState(true); }
  /** Source-event retirement can itself synchronously call abort listeners.
   * Run it only after the same logical shared reset as lexical search. */
  invalidateSource(obligations: readonly (() => void)[]): void {
    if (this.disposed) return;
    const revision = this.advanceSourceAuthority();
    for (const run of obligations) {
      // Capacity cannot recover before this synchronous enqueue completes.
      // Overflow is already latched; do not scan the full ledger again for
      // every remaining source callback in an oversized batch.
      if (!this.enqueueRetirement({kind:'source',revision,run,attempted:false})) break;
    }
    // Nested source work joins the running wave. If the wave belongs to an
    // ordinary shared reset, revoke any lexical reservation made in its callbacks.
    if (this.retirement.sourceRunning) return;
    if (this.retirement.running) {
      // Promote the existing wave to source retirement even if there is no
      // concrete obligation. Its outer drain owns release of this barrier.
      this.retirement.startSourceDrain();
      this.resetSharedState({phase:'idle',message:'Results cleared; search to verify current sources.',response:null},undefined,true);
      if (!this.disposed) this.reserveRetirementPublication();
      return;
    }
    this.transitionSourceRetirement(false);
  }
  /** Derive the reservation set from the existing slots and ledger. No
   * parallel lifetime registry: an owner transferred to a detached pin is
   * still counted, and a slot alias or a prepared policy owner counts once. */
  private concreteOwners(): Set<AbortController> {
    const owners = new Set<AbortController>();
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
    for (const owner of this.retirement.ownerPins()) owners.add(owner);
    return owners;
  }
  private concreteAdmissionAvailable(candidate?: AbortController): boolean {
    const owners = this.concreteOwners();
    return !this.disposed && !this.retirement.overflow &&
      (owners.size < MAX_CONCRETE_RETIREMENT_OWNERS ||
        owners.size === MAX_CONCRETE_RETIREMENT_OWNERS && !!candidate && owners.has(candidate));
  }
  private enqueueRetirement(obligation: RetirementObligation): boolean {
    if (!this.retirement.acceptsOwner(obligation.owner)) return false;
    if (
      obligation.kind === 'source' &&
      this.retirement.sourceCapacityReached(MAX_SOURCE_RETIREMENT_OBLIGATIONS)
    ) {
      this.markRetirementOverflow();
      return false;
    }
    if (obligation.kind !== 'source') {
      // Admission reserves the concrete owner before callbacks. Even an
      // inconsistent internal transfer must never discard an owned abort:
      // latch terminal-only overflow and retain the already owned obligation.
      const owners = this.concreteOwners();
      if (obligation.owner) owners.add(obligation.owner);
      if (owners.size > MAX_CONCRETE_RETIREMENT_OWNERS) this.markRetirementOverflow();
    }
    return this.retirement.enqueue(obligation);
  }
  private drainRetirements(): void {
    if (!this.retirement.startDrain()) return;
    const sourceRunningAtEntry = this.retirement.sourceRunning;
    try {
      // Each concrete obligation is attempted at most once per bounded wave.
      // Nested work may join it, but cannot recursively retry a failure.
      let sourceAttempts = 0, concreteAttempts = 0;
      // Preserve the source-wave budget, while reserving attempts for every
      // concrete owner, including one terminal retry of previously failed
      // owners. A running owner is never retried by nested disposal.
      // A shared drain closes concrete admission. Its entry set contains all
      // existing owners, including not-yet-enqueued slots; nested transfers
      // cannot grow it. Allow one initial attempt and one terminal retry.
      const concreteBudget = 2 * Math.max(MAX_CONCRETE_RETIREMENT_OWNERS,this.concreteOwners().size);
      for (let count = 0; count < MAX_SOURCE_RETIREMENT_OBLIGATIONS + concreteBudget; count++) {
        if (this.disposed && !this.terminalRetired) break;
        const next = this.retirement.executeNext(
          MAX_SOURCE_RETIREMENT_OBLIGATIONS,
          sourceAttempts,
          concreteAttempts,
          concreteBudget,
          (obligation) => {
            if (obligation.kind === 'source') {
              sourceAttempts++;
              return !this.disposed;
            }
            concreteAttempts++;
            return true;
          },
        );
        if (!next) break;
        const obligation = next.pin;
        if (next.succeeded === false) this.reportRetirementFailure(obligation);
        // A role cancellation that joined this wave needs its evidence
        // notification even when the caller returned before physical abort.
        if (obligation.kind === 'role' && !this.disposed) this.emitEvidence();
      }
    } finally {
      this.retirement.finishDrain(sourceRunningAtEntry);
      // A nested source event may promote an ordinary drain. Restore only
      // the outer source owner's state; never clear its active barrier.
      this.releaseRetiredScopedRetrieval();
      if (
        !this.disposed &&
        !this.publication.sharedResetDepth &&
        !this.retirement.sourceRunning &&
        this.explicitRetirementPending &&
        !this.sharedPublicationPending()
      )
        this.reserveRetirementPublication();
      this.completeRetirementPublication();
    }
  }
  private transitionSourceRetirement(retry: boolean): void {
    if (this.disposed || this.retirement.running || this.retirement.sourceRunning) return;
    // An evidence-only recovery can enter the source retirement barrier
    // without an earlier source event. Seal before that temporary loss.
    if(retry&&!this.sourceRetirementPending)this.advanceSourceAuthority();
    if (!this.retirement.startSourceDrain()) return;
    try {
      if (retry) this.retirement.retryNonRunningNonRole();
      this.resetSharedState({phase:'idle',message:'Results cleared; search to verify current sources.',response:null},undefined,true);
    } finally {
      this.retirement.finishSourceDrain();
      if (!this.disposed) this.emit();
      else this.completeRetirementPublication();
    }
  }
  private resetSharedState(state: UiState, reserve?: (revision: number) => void, invalidateHistory = false): number {
    const revision = this.basic.reset(failure('SUPERSEDED'));
    this.publication.beginReset();
    try {
      // Commit ownership and reserve the new job before synchronous abort
      // callbacks. A nested reset or terminal seal can then settle that job,
      // never be overwritten by the interrupted caller, and own publication.
      // Ordinary Basic Search is not a chat authority transition.  Source,
      // runtime, provider or host revocation must clear history before any
      // cancellation callback can reenter.
      if (invalidateHistory) {this.clearAllRetainedHistory();this.revokeLocalPolicyPreview();}
      this.state = state;
      this.revokeGraphOperation();
      reserve?.(revision);
      this.revokeScopedRetrieval();
      this.revokeEvidence();
      if (
        !this.disposed &&
        !this.retirement.running &&
        (this.retirement.some((item) => !item.role && !this.independentBasicPin(item)) ||
          this.retirement.overflow)
      )
        this.failRetirement();
      return revision;
    } finally {
      this.publication.endReset();
      // A nested search may already have published, but dispatch must wait
      // for the outermost abort wave to finish.
      // Only a superseding transition owns a deferred reservation here.
      // The surviving caller still owns its ordinary explicit publication.
      if (this.revision !== revision) this.completeRetirementPublication();
    }
  }
  private failRetirement(): void {
    this.basic.rejectPending(failure('INTERNAL_FAILURE'));
    this.state = {phase:'error',message:'INTERNAL_FAILURE',response:null};
  }
  private ownsRevision(revision: number): boolean {
    return !this.disposed && this.revision === revision;
  }
  private invalidateState(invalidateHistory = false, final = false, retireHost?: RetirementTarget, requireRetirement = false): void {
    const revision = this.resetSharedState({phase:'idle',message:'Results cleared; search to verify current sources.',response:null},undefined,invalidateHistory);
    if (this.ownsRevision(revision)) this.emit(final, retireHost, requireRetirement);
  }
  message(error: string): void {
    if (this.disposed) return;
    // Publish only the committed transition; no continuation after observers.
    const revision = this.resetSharedState({phase:'error',message:safeCode(error)!,response:null});
    if (this.ownsRevision(revision)) this.emit();
  }
  async search(input: unknown): Promise<ApiResult<SearchResponse>> {
    let request: SearchRequest;
    try { request = parseSearch(input); } catch { return failure('INVALID_REQUEST'); }
    if (this.disposed || !this.enabled) return failure('DISABLED');
    if (this.runtimeSettingsChanging) return failure('SUPERSEDED');
    if (this.basicRetirementPending) return failure('INTERNAL_FAILURE');
    if (this.sharedAuthorityFault && this.publication.pendingHostRetirement && this.notifying)
      return failure('INTERNAL_FAILURE');
    if (!this.engine) return failure(this.error ?? 'INDEX_UNAVAILABLE');
    if (this.publication.sharedResetDepth && this.sharedAuthorityFault)
      return failure('INTERNAL_FAILURE');
    let revision!: number;
    const result = new Promise<ApiResult<SearchResponse>>(resolve => {
      revision = this.resetSharedState(
        { phase: 'searching', message: 'Verifying original sources…', response: null },
        (owned) => {
          this.basic.reserveAt(owned, request, resolve);
        },
      );
    });
    if (this.ownsRevision(revision)) this.emit();
    return result;
  }
  /** Explicit local graph retrieval. The result is held only as the current
   * presentation authority and is deliberately excluded from lexical state. */
  graphSearch(input:unknown,presentationOwner?:object):Promise<ApiResult<LocalGraphResult>> {
    let request:ReturnType<typeof parseGraphQuery>;
    try { request=parseGraphQuery(input); }
    catch(error){return Promise.resolve(failure(error instanceof StandaloneError?error.code:'GRAPH_REQUEST_INVALID'));}
    if(this.disposed||!this.enabled)return Promise.resolve(failure('DISABLED'));
    if(this.paused)return Promise.resolve(failure('PAUSED'));
    if(this.explicitRetirementPending)return Promise.resolve(failure('INTERNAL_FAILURE'));
    if(this.sharedAuthorityTransition()||this.notifying||this.retirement.running)return Promise.resolve(failure('SUPERSEDED'));
    const engine=this.engine;
    if(!engine?.captureLocalGraph)return Promise.resolve(failure(this.error??'GRAPH_UNAVAILABLE'));
    if (
      this.basic.isActive ||
      this.basic.hasPending ||
      this.scopedRetrieval ||
      !this.concreteAdmissionAvailable()
    )
      return Promise.resolve(failure('BUSY'));
    let finish!:(value:ApiResult<LocalGraphResult>)=>void;
    const result=new Promise<ApiResult<LocalGraphResult>>(resolve=>{finish=resolve;});
    let operation!: GraphOperation;
    const revision = this.resetSharedState(
      {
        phase: 'idle',
        message: 'Results cleared; search to verify current sources.',
        response: null,
      },
      (owned) => {
        operation = this.graph.begin(presentationOwner, engine, owned, this.sourceRevision, finish);
      },
    );
    if(this.ownsRevision(revision))this.emit();
    void (async()=>{
      let value:ApiResult<LocalGraphResult>;
      try{
        if(!this.graphCurrent(operation)||this.sharedAuthorityTransition())throw new StandaloneError('SUPERSEDED');
        if (
          !this.graph.captureLease(operation, (exactEngine, signal) =>
            exactEngine.captureLocalGraph!(request, signal),
          )
        )
          throw new StandaloneError('SUPERSEDED');
        if(!this.graphCurrent(operation))throw new StandaloneError('SUPERSEDED');
        const graph = await this.graph.read(operation);
        if (
          !this.graphCurrent(operation) ||
          graph.requestId !== request.requestId ||
          JSON.stringify(graph.scope.selector) !== JSON.stringify(request.scope)
        )
          throw new StandaloneError('GRAPH_SOURCE_STALE');
        // Exact graph read ends with full-catalog authentication. No async work
        // between that verified completion and graph-only publication.
        const admitted = this.graph.admitResult(operation, graph);
        if (!admitted) throw new StandaloneError('SUPERSEDED');
        this.graph.exitInFlight(operation);
        this.emit();
        if(!this.graphCurrent(operation)||this.sharedAuthorityTransition())throw new StandaloneError('SUPERSEDED');
        value = { apiVersion: 1, ok: true, value: admitted };
      }catch(error){
        value = failure(
          !this.graph.isLive(operation)
            ? 'SUPERSEDED'
            : error instanceof StandaloneError
              ? error.code
              : 'INTERNAL_FAILURE',
        );
        if (this.graph.isCurrent(operation)) {
          this.revokeGraphOperation(operation, value.error);
          this.drainRetirements();
        }
      }
      this.graph.exitInFlight(operation);
      this.graph.settle(operation, value);
    })();
    return result;
  }
  /** A closing panel may retire only its own graph operation. */
  retireGraphPresentation(owner: object): void {
    const operation = this.graph.current();
    if (operation && this.graph.matchesPresentationOwner(operation, owner)) this.invalidate();
  }
  /** Detached immutable current view, not a source/disclosure authority. */
  graphSnapshot(): LocalGraphResult | null {
    return this.graph.snapshot((operation) => this.graphCurrent(operation));
  }
  graphResultCurrent(expected:LocalGraphResult):boolean {
    return this.graphSnapshot()===expected;
  }
  /** Only exact current result identity and bounded indexes select evidence.
   * A cloned/foreign/previous view cannot open a newer result by index. */
  async openGraphEvidence(expected:LocalGraphResult,index:number,step?:number,anchor?:number):Promise<ApiResult<null>> {
    const operation = this.graph.current(),
      result = operation ? this.graph.result(operation) : undefined;
    if (!result || !this.graphNavigationAllowed(operation, result, expected, index))
      return failure('NAVIGATION_REJECTED');
    const candidate = result.candidates[index];
    if(!candidate)return failure('NAVIGATION_REJECTED');
    let excerpt:GraphExcerpt=candidate;
    if(step!==undefined||anchor!==undefined){
      if(!Number.isSafeInteger(step)||!Number.isSafeInteger(anchor)||step!<0||anchor!<0)return failure('NAVIGATION_REJECTED');
      const item=candidate.path[step!]?.anchorEvidence[anchor!];
      if(!item)return failure('NAVIGATION_REJECTED');
      excerpt=item;
    }
    const authority:NavigationAuthority={
      current:()=>{if(!this.graphCurrent(operation)||this.sharedAuthorityTransition())throw new StandaloneError('NAVIGATION_REJECTED');},
      verify: async () => {
        authority.current();
        await this.graph.verify(operation);
        authority.current();
      },
    };
    this.graph.enterNavigation(operation);
    try{
      authority.current();
      await this.navigate(this.graphExcerptHit(excerpt,expected.generationId),authority);
      authority.current();
      return {apiVersion:1,ok:true,value:null};
    }catch{
      if (this.graph.isCurrent(operation)) {
        this.revokeGraphOperation(operation, 'NAVIGATION_REJECTED');
        this.reserveRetirementPublication();
        this.drainRetirements();
      }
      return failure('NAVIGATION_REJECTED');
    } finally {
      this.graph.exitInFlight(operation);
    }
  }
  private graphNavigationAllowed(
    operation: GraphOperation | undefined,
    result: LocalGraphResult,
    expected: LocalGraphResult,
    index: number,
  ): operation is GraphOperation {
    return (
      !!operation &&
      result === expected &&
      this.graphCurrent(operation) &&
      !this.sharedAuthorityTransition() &&
      Number.isSafeInteger(index) &&
      index >= 0 &&
      !this.graph.isInFlight(operation)
    );
  }
  private graphCurrent(operation: GraphOperation): boolean {
    return (
      !this.disposed &&
      this.graph.isLive(operation) &&
      this.graph.matchesContext(operation, this.revision, this.sourceRevision, this.engine!) &&
      !this.runtimeSettingsChanging &&
      !this.publication.sharedResetDepth &&
      !this.publication.revokingSharedAuthority &&
      !this.sharedAuthorityFault &&
      this.enabled &&
      !this.paused &&
      this.graph.leaseCurrent(operation)
    );
  }
  private graphExcerptHit(excerpt:GraphExcerpt,generationId:string):EvidenceHit {
    return {sourceId:excerpt.sourceId,sourceSha256:excerpt.sourceSha256,originalExcerpt:excerpt.excerpt,
      sourceLocators:[structuredClone(excerpt.locator)],rank:1,lexicalRank:1,retrievalMode:'lexical',indexGenerationId:generationId,
      score:0,headings:[],wikiLinks:[],properties:[]};
  }
  private revokeGraphOperation(operation = this.graph.current(), code = 'SUPERSEDED'): void {
    this.graph.retire(operation, code, (owner, revision) => {
      this.enqueueRetirement({
        kind: 'evidence',
        revision,
        owner,
        attempted: false,
        run: () => owner.abort(),
      });
    });
  }
  /**
   * Host-only retrieval capability. Cancellation is tied to this exact turn;
   * neither a lease nor generation/disclosure permission leaves the controller.
   */
  startScopedChatRetrieval(selector: unknown, input: unknown): ScopedRetrievalTurn {
    return this.beginScopedRetrieval(selector,input);
  }
  openRetainedChatSession(): RetainedChatSessionOwner {
    if (this.disposed) throw new ProviderFailure('DISABLED');
    const session = this.retainedSessions.open(
      MAX_CHAT_SESSIONS,
      this.scopedRetrieval?.retained?.session,
    );
    if (!session) throw new ProviderFailure('LIMIT_EXCEEDED');
    return session;
  }
  closeRetainedChatSession(session: RetainedChatSessionOwner): void {
    if (!this.retainedSessions.close(session)) return;
    const operation = this.scopedRetrieval;
    if (operation?.retained?.session === session) this.retireScopedRetrieval(operation,'CANCELLED');
  }
  /** Prior IDs are host-issued opaque completed-question IDs only. */
  startRetainedChatTurn(
    session: RetainedChatSessionOwner,
    selector: unknown,
    input: unknown,
    priorQuestionIds: unknown = [],
  ): RetainedScopedRetrievalTurn {
    const owner = this.retainedSessions.issueTurn(session) ?? Object.freeze({});
    let priorIds: readonly string[];
    try {
      priorIds = this.selectedPriorIds(session, priorQuestionIds);
    } catch {
      return Object.freeze({ owner, result: Promise.resolve(chatFailure('DISCLOSURE_DENIED')) });
    }
    const turn = this.beginScopedRetrieval(selector, input, {
      session,
      owner,
      priorIds,
      generation: new RetainedGenerationLifecycle(),
    });
    return Object.freeze({ owner, result: turn.result });
  }
  private ownedRetainedTurn(session: RetainedChatSessionOwner, owner: RetainedChatTurnOwner): ActiveScopedRetrieval | undefined {
    const operation = this.scopedRetrieval;
    return !this.disposed && this.retainedSessions.has(session) && operation && !operation.retired
      && operation.retained?.session === session && operation.retained.owner === owner ? operation : undefined;
  }
  /** Presentation-only ownership check; never grants disclosure or reads sources. */
  retainedChatTurnCurrent(session:RetainedChatSessionOwner,owner:RetainedChatTurnOwner):boolean {
    if(!this.observeSourceScope())return false;
    const operation=this.ownedRetainedTurn(session,owner);
    if(!operation||operation.revision!==this.revision||operation.sourceRevision!==this.sourceRevision)return false;
    try{return remainingOperationMs(operation.context)>0;}catch{return false;}
  }
  cancelRetainedChatTurn(session: RetainedChatSessionOwner, owner: RetainedChatTurnOwner): void {
    const operation = this.ownedRetainedTurn(session,owner);
    if (operation) this.retireScopedRetrieval(operation,'CANCELLED');
  }
  /** Metadata only. Content requires the fresh, local verified read below. */
  readRetainedChatHistory(session:RetainedChatSessionOwner):readonly Pick<CompletedChatTurn,'id'|'questionDigest'|'completedAt'>[] {
    if(!this.observeSourceScope())return [];
    const entry=this.retainedSessions.get(session);
    if (!entry || this.disposed) throw new ProviderFailure('CANCELLED');
    this.retainedSessions.touch(session, entry.history, Date.now());
    return entry.history.map(({id,questionDigest,completedAt})=>({id,questionDigest,completedAt}));
  }
  private historyPolicyScope(scope:ScopeSnapshot,config:ProviderConfig):GenerationHistoryScope {
    return {role:'generation',config,scopeId:scope.rootId,scopeBinding:hash(JSON.stringify(scope)),
      scopeSources:scope.sources,sources:[]};
  }
  private historyPolicyRevision(scope:ScopeSnapshot,config:ProviderConfig,port:GenerationPolicyPort|undefined):string|null {
    if(this.selectedGenerationPolicy()!==port)throw new ProviderFailure('CANCELLED');
    if(!port)return null;
    const revision=port.historyRevision?.(this.historyPolicyScope(scope,config));
    if(!isDigest(revision)||this.selectedGenerationPolicy()!==port)throw new ProviderFailure('CANCELLED');
    return revision;
  }
  private historyCompatible(entry:RetainedChatSession,scope:ScopeSnapshot,config:ProviderConfig):boolean {
    if(!entry.history.length)return true;
    try{
      const policy=this.selectedGenerationPolicy(),scopeDigest=hash(JSON.stringify(scope));
      const configuration=JSON.stringify([configDigest('generation',config),scope.rootId]);
      if(entry.policyPort!==policy||!entry.history.every(turn=>turn.scopeDigest===scopeDigest
        &&turn.sourceRevision===this.sourceRevision&&turn.generationId===scope.generationId&&turn.configuration===configuration))return false;
      const revision=this.historyPolicyRevision(scope,config,policy);
      return entry.history.every(turn=>turn.lineage.policyRevision===revision);
    }catch{return false;}
  }
  /** Same physical slot as retained retrieval. A historical proof is not a
   * grant; local display reauthenticates exact membership, originals and spans. */
  readVerifiedRetainedChatHistory(session:RetainedChatSessionOwner):Promise<ApiResult<readonly CompletedChatTurn[]>> {
    return this.withVerifiedRetainedChatHistory(session,{apiVersion:1,ok:true,value:[]},history=>structuredClone(history));
  }
  /** Never accept a UI-supplied path, span or citation object. */
  openRetainedChatCitation(session:RetainedChatSessionOwner,turnId:string,claimIndex:number,citationIndex:number):Promise<ApiResult<null>> {
    const lookup=(history:readonly CompletedChatTurn[])=>history.find(turn=>turn.id===turnId)?.claims[claimIndex]?.citations[citationIndex];
    const entry=this.retainedSessions.get(session);
    if(!entry||typeof turnId!=='string'||!Number.isSafeInteger(claimIndex)||claimIndex<0
      ||!Number.isSafeInteger(citationIndex)||citationIndex<0||!lookup(entry.history))
      return Promise.resolve(chatFailure('NAVIGATION_REJECTED'));
    return this.withVerifiedRetainedChatHistory(session,chatFailure('NAVIGATION_REJECTED'),async(history,authority)=>{
      const hit=lookup(history);
      if(!hit)throw new StandaloneError('NAVIGATION_REJECTED');
      authority.current();
      await this.navigate(structuredClone(hit),authority);
      authority.current();
      return null;
    });
  }
  private withVerifiedRetainedChatHistory<T>(session:RetainedChatSessionOwner,empty:ApiResult<T>,
    complete:(history:readonly CompletedChatTurn[],authority:NavigationAuthority)=>T|Promise<T>):Promise<ApiResult<T>> {
    const entry=this.retainedSessions.get(session),engine=this.engine,port=this.generationPort;
    if(!entry||this.disposed||!this.enabled||this.paused||this.sharedAuthorityTransition())return Promise.resolve(chatFailure('CANCELLED'));
    if(!entry.history.length)return Promise.resolve(empty);
    if(!engine?.captureChatScope||!port)return Promise.resolve(chatFailure('NOT_READY'));
    if (
      !this.embeddingAdmissionAvailable() ||
      this.basic.isActive ||
      this.basic.hasPending ||
      !this.concreteAdmissionAvailable()
    )
      return Promise.resolve(chatFailure('BUSY'));
    const abort=new AbortController(),history=entry.history;
    let context:CallContext;
    try{context=bindActiveDeadline({signal:abort.signal,deadlineUnixMs:Date.now()+SCOPED_RETRIEVAL_TIMEOUT_MS},SCOPED_RETRIEVAL_TIMEOUT_MS);}
    catch{return Promise.resolve(chatFailure('TIMEOUT'));}
    let finish!:(result:ApiResult<T>)=>void;
    const result=new Promise<ApiResult<T>>(resolve=>{finish=resolve;});
    const operation = new ScopedOperationLifecycle<ApiResult<SearchResponse>, RetainedScopedTurn>({
      abort,
      context,
      revision: this.revision,
      sourceRevision: this.sourceRevision,
      resolve: (result) => {
        if (!result.ok) finish(result);
      },
      retained: {
        session,
        owner: Object.freeze({}),
        generation: new RetainedGenerationLifecycle(),
      },
    });
    this.scopedSlot.reserve(operation);
    const check=():void=>{
      remainingOperationMs(context);
      if(this.scopedRetrieval!==operation||operation.retired||this.sharedAuthorityTransition()||!this.enabled||this.paused
        ||this.engine!==engine||this.generationPort!==port||this.revision!==operation.revision||this.sourceRevision!==operation.sourceRevision
        ||this.retainedSessions.get(session)!==entry||entry.history!==history)throw new ProviderFailure('CANCELLED');
    };
    const clear=():void=>{if(this.retainedSessions.get(session)===entry&&entry.history===history)this.clearRetainedHistory(session);};
    operation.setTimeout(() => {
      clear();
      this.retireScopedRetrieval(operation, 'TIMEOUT');
    }, SCOPED_RETRIEVAL_TIMEOUT_MS);
    void(async()=>{
      try{
        check();
        const scope=await engine.captureChatScope!(structuredClone(history[0]!.lineage.selector),abort.signal);check();
        const compatible=():void=>{
          check();
          const pref=port.config();
          if(pref.state!=='configured'||port.scopeId()!==scope.snapshot.rootId||!scope.current()
            ||!this.historyCompatible(entry,scope.snapshot,pref))throw new ProviderFailure('SOURCE_STALE');
          check();
        };
        await verifyRetainedHistory(
          {
            operation,
            current: compatible,
            history,
            scope: { snapshot: scope.snapshot, verify: () => scope.verify() },
            citations: { verify: (citation) => port.verify(citation) },
          },
          async (authority) => {
            const value = await complete(history, authority);
            compatible();
            this.retainedSessions.touch(session, history, Date.now());
            operation.clearTimeout();
            operation.finishWork();
            this.scopedSlot.release(operation);
            finish({ apiVersion: 1, ok: true, value });
          },
        );
      }catch(error){
        if(!operation.retired){
          clear();
          const reason=deadlineFailure(context)?.code??(error instanceof ProviderFailure||error instanceof StandaloneError?error.code:'SOURCE_STALE');
          this.retireScopedRetrieval(operation,reason);
        }
      } finally {
        operation.finishWork();
        this.releaseRetiredScopedRetrieval();
      }
    })();
    return result;
  }
  private selectedPriorIds(session:RetainedChatSessionOwner,value:unknown):readonly string[] {
    if (!Array.isArray(value) || value.length>2 || value.some(id=>typeof id!=='string')) throw new ProviderFailure('DISCLOSURE_DENIED');
    const entry=this.retainedSessions.get(session);
    if (new Set(value).size!==value.length || !value.every(id=>entry?.history.some(turn=>turn.id===id)))
      throw new ProviderFailure('DISCLOSURE_DENIED');
    return Object.freeze([...value]);
  }
  private clearRetainedHistory(session: RetainedChatSessionOwner | undefined): void {
    this.retainedSessions.clearHistory(session);
  }
  private clearAllRetainedHistory(): void {
    this.retainedSessions.clearAllHistory();
  }
  private clearRetainedGeneration(retained: RetainedScopedTurn): void {
    retained.generation.clear();
  }
  private retainedGenerationCurrent(operation:ActiveScopedRetrieval, retained:RetainedScopedTurn,
    stamp:GenerationCredentialStamp): {config:ProviderConfig;binding:string;scopeId:string;port:RerankPort} {
    try {
      const check=retained.check, lease=retained.lease, pinned=retained.configuration;
      if (!check || !lease || !pinned || !operation.inFlight) throw new ProviderFailure('CANCELLED');
      check();
      const port=this.generationPort, preference=port?.config();
      if (!port || preference?.state!=='configured') throw new ProviderFailure('NOT_READY');
      const config=structuredClone(pilotConfig(preference)), binding=configDigest('generation',config);
      const scopeId=port.scopeId();
      if (!isDigest(scopeId) || scopeId!==lease.snapshot.rootId || JSON.stringify([binding,scopeId])!==pinned)
        throw new ProviderFailure('CANCELLED');
      check();
      if (this.ownedRetainedTurn(retained.session,retained.owner)!==operation || retained.check!==check
        || retained.lease!==lease || retained.configuration!==pinned
        || !this.generationCredential.current(retained.owner,binding,stamp)) throw new ProviderFailure('CANCELLED');
      const entry=this.retainedSessions.get(retained.session),history=entry?.history;
      if(retained.prior?.length&&(!entry||!this.historyCompatible(entry,lease.snapshot,config)||entry.history!==history))
        throw new ProviderFailure('CANCELLED');
      check();
      if (retained.prior?.some(item=>!history?.some(turn=>turn.id===item.id && turn.questionDigest===item.questionDigest && turn.question===item.question)))
        throw new ProviderFailure('CANCELLED');
      return {config,binding,scopeId,port};
    } catch(error) {
      this.clearRetainedHistory(retained.session);
      this.retireScopedRetrieval(operation,error instanceof ProviderFailure || error instanceof StandaloneError ? error.code : 'CANCELLED');
      throw error instanceof ProviderFailure ? error : new ProviderFailure('CANCELLED');
    }
  }
  private selectedGenerationPolicy():GenerationPolicyPort|undefined {
    const port=this.generationPolicyPort;
    return port&&(port.selected?.()??true)?port:undefined;
  }
  private selectedRerankPolicy():RerankPolicyPort|undefined {
    const port=this.rerankPolicyPort;return port&&(port.selected?.()??true)?port:undefined;
  }
  private async evaluateRetainedGenerationPolicy(
    preview: Pick<
      RetainedChatGenerationPreview,
      'config' | 'scopeId' | 'scopeDigest' | 'composedQuestion'
    >,
    scope: ScopeSnapshot,
    hits: readonly EvidenceHit[],
    stamp: GenerationCredentialStamp,
    context: CallContext,
    current: () => boolean,
  ): Promise<GenerationPolicyBinding> {
    const port = this.selectedGenerationPolicy();
    if (!port) throw new ProviderFailure('DISCLOSURE_DENIED');
    const input = retainedPolicyInput(preview, scope, hits, stamp, context);
    return this.generationPolicyGate.evaluate(
      port,
      input,
      context,
      () => current() && this.selectedGenerationPolicy() === port && current(),
    );
  }
  private prepareCompletedTurn(
    session: RetainedChatSessionOwner,
    retained: RetainedScopedTurn,
    preview: RetainedChatGenerationPreview,
    claims: readonly GeneratedEvidenceClaim[],
    policyPort: GenerationPolicyPort | undefined,
    historyRevision: string | null,
  ): () => boolean {
    return prepareCompletedTurn(session, retained, preview, claims, policyPort, historyRevision, {
      sessions: this.retainedSessions,
      engine: () => this.engine,
      generationPort: () => this.generationPort,
      revision: () => this.revision,
      sourceRevision: () => this.sourceRevision,
      disposed: () => this.disposed,
      compatible: (entry, scope, config) => this.historyCompatible(entry, scope, config),
      selectedPolicy: () => this.selectedGenerationPolicy(),
      historyRevision: (scope, config, policy) => this.historyPolicyRevision(scope, config, policy),
      clearHistory: (session) => this.clearRetainedHistory(session),
    });
  }
  /** Classifications are explicit, per detached item attestations. */
  createRetainedChatClassificationDraft(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    stamp: GenerationCredentialStamp,
  ): RetainedChatClassificationDraft {
    return createRetainedDraft(
      this.ownedRetainedTurn(session, owner),
      stamp,
      this.retainedDraftPort(),
    );
  }
  attestRetainedChatClassification(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
    itemId: string,
    classification: Classification | 'blocked',
  ): RetainedChatClassificationDraft {
    return attestRetainedDraft(
      this.ownedRetainedTurn(session, owner),
      draft,
      itemId,
      classification,
      this.retainedDraftPort(),
    );
  }
  private retainedDraftPort(): RetainedDraftPort {
    return {
      current: (operation, retained, stamp) =>
        this.retainedGenerationCurrent(operation, retained, stamp),
      retire: (operation, code) => this.retireScopedRetrieval(operation, code),
      releaseRetired: () => this.releaseRetiredScopedRetrieval(),
      clearHistory: (session) => this.clearRetainedHistory(session),
      selectedPolicy: () => this.selectedGenerationPolicy(),
      nextSequence: () => ++this.sequence,
    };
  }
  prepareRetainedChatGeneration(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
  ): Promise<RetainedChatGenerationPreview> {
    return prepareRetainedGeneration(
      this.ownedRetainedTurn(session, owner),
      draft,
      this.retainedPreparationPort(),
    );
  }
  private retainedPreparationPort(): RetainedPreparationPort {
    return {
      current: (operation, retained, stamp) =>
        this.retainedGenerationCurrent(operation, retained, stamp),
      selectedPolicy: () => this.selectedGenerationPolicy(),
      historyRevision: (scope, config, policy) => this.historyPolicyRevision(scope, config, policy),
      evaluatePolicy: (...args) => this.evaluateRetainedGenerationPolicy(...args),
      retire: (operation, code) => this.retireScopedRetrieval(operation, code),
      releaseRetired: () => this.releaseRetiredScopedRetrieval(),
    };
  }
  /** One-shot trusted-host consent. The response is detached verified claims. */
  confirmRetainedChatGeneration(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    preview: RetainedChatGenerationPreview,
  ): Promise<ApiResult<readonly GeneratedEvidenceClaim[]>> {
    return confirmRetainedGeneration(this.ownedRetainedTurn(session, owner), owner, preview, {
      ...this.retainedPreparationPort(),
      generator: this.generator,
      credential: this.generationCredential,
      preparePublication: (retained, preview, claims, policy, revision) =>
        this.prepareCompletedTurn(session, retained, preview, claims, policy, revision),
      publicationCurrent: (operation) =>
        !this.disposed &&
        this.revision === operation.revision &&
        this.sourceRevision === operation.sourceRevision &&
        this.retainedSessions.has(session),
    });
  }
  /** Trusted host input boundary. No provider I/O, grant, or secret is returned.
   * A resolver is injected by the host, never selected by a turn caller. */
  bindRetainedGenerationCredential(session:RetainedChatSessionOwner,owner:RetainedChatTurnOwner,
    token:string):Promise<GenerationCredentialStamp> {
    return this.bindRetainedCredential(session,owner,{token});
  }
  resolveRetainedGenerationCredential(session:RetainedChatSessionOwner,owner:RetainedChatTurnOwner):Promise<GenerationCredentialStamp> {
    return this.bindRetainedCredential(session,owner);
  }
  clearRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): void {
    const operation = this.ownedRetainedTurn(session, owner);
    if (!operation) return;
    this.generationCredential.revoke(owner);
    this.clearRetainedHistory(session);
    this.clearRetainedGeneration(operation.retained!);
    // An outstanding resolver may not be replaced until physically settled.
    if (
      operation.retained?.rejectCredential ||
      operation.retained?.generation.busy ||
      operation.retained?.prior?.length
    )
      this.retireScopedRetrieval(operation, 'CANCELLED');
  }
  private bindRetainedCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    input?: { token: string },
  ): Promise<GenerationCredentialStamp> {
    return bindRetainedCredential(this.ownedRetainedTurn(session, owner), session, owner, input, {
      credential: this.generationCredential,
      generationPort: () => this.generationPort,
      resolver: () => this.credentialResolver,
      clearHistory: (session) => this.clearRetainedHistory(session),
      retire: (operation, code) => this.retireScopedRetrieval(operation, code),
      releaseRetired: () => this.releaseRetiredScopedRetrieval(),
    });
  }
  /** Local-only read. A non-cancellable verification occupies the same physical
   * slot until it settles; cancellation settles the caller without transferring
   * the lease or allowing a new turn to bypass the drain. */
  readRetainedChatTurn(session: RetainedChatSessionOwner, owner: RetainedChatTurnOwner): Promise<ApiResult<RetainedScopedView>> {
    const operation = this.ownedRetainedTurn(session,owner);
    if (!operation) return Promise.resolve(failure('SUPERSEDED'));
    if (operation.inFlight) return Promise.resolve(failure('BUSY'));
    const retained = operation.retained!;
    const {lease,response,check} = retained;
    if (!lease || !response || !check) return Promise.resolve(failure('INTERNAL_FAILURE'));
    operation.startWork();
    const result = new Promise<ApiResult<RetainedScopedView>>(resolve=>{retained.finishRead=resolve;});
    void (async()=>{
      try {
        await operation.read(check, () => lease.verify());
        const detached = structuredClone({scope:lease.snapshot,response});
        check();
        retained.finishRead?.({apiVersion:1,ok:true,value:detached});
      } catch(error) {
        const code = deadlineFailure(operation.context)?.code ?? (error instanceof StandaloneError || error instanceof ProviderFailure
          ? error.code : 'INTERNAL_FAILURE');
        this.retireScopedRetrieval(operation,code);
      } finally {
        retained.finishRead=undefined;
        operation.finishWork();
        this.releaseRetiredScopedRetrieval();
      }
    })();
    return result;
  }
  private beginScopedRetrieval(selector: unknown, input: unknown, retained?: RetainedScopedTurn): ScopedRetrievalTurn {
    const rejected = (code:string):ScopedRetrievalTurn =>
      Object.freeze({result:Promise.resolve(failure(code)),cancel:()=>{}});
    let request: ScopedSearch, selection: ScopeSelector;
    try {
      if (!isRecord(input) || Object.keys(input).some(key => !['requestId','query','limit','matchMode'].includes(key)))
        throw new StandaloneError('INVALID_REQUEST');
      const parsed = parseSearch({protocolVersion:2,requestId:input.requestId,query:input.query,requestedMode:'lexical',
        limit:input.limit,...(input.matchMode === undefined ? {} : {matchMode:input.matchMode})});
      request = {requestId:parsed.requestId,query:parsed.query,limit:parsed.limit,matchMode:parsed.matchMode};
      selection = parseScopeSelector(selector);
    } catch(error) { return rejected(error instanceof StandaloneError ? error.code : 'INVALID_REQUEST'); }
    if (this.disposed || !this.enabled) return rejected('DISABLED');
    if (retained && !this.retainedSessions.has(retained.session)) return rejected('SUPERSEDED');
    if (this.paused) return rejected('PAUSED');
    if (this.runtimeSettingsChanging || this.sharedRetirementTransition()) return rejected('SUPERSEDED');
    // Preserve the physical-slot BUSY result during an ordinary standalone drain.
    if (this.retirement.running) return rejected('BUSY');
    const engine = this.engine;
    if (!engine?.captureChatScope) return rejected('CAPABILITY_UNAVAILABLE');
    if (
      this.generationCredential.exclusiveBusy ||
      this.generationAdmissionDepth ||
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
    )
      return rejected('BUSY');
    const abort = new AbortController();
    let context: CallContext;
    try {
      context = bindActiveDeadline({signal:abort.signal,deadlineUnixMs:Date.now()+SCOPED_RETRIEVAL_TIMEOUT_MS},
        SCOPED_RETRIEVAL_TIMEOUT_MS);
    } catch { return rejected('TIMEOUT'); }
    let finish!: ActiveScopedRetrieval['finish'];
    const result = new Promise<ApiResult<SearchResponse>>(resolve=>{finish=resolve;});
    const operation = new ScopedOperationLifecycle<ApiResult<SearchResponse>, RetainedScopedTurn>({
      abort,
      context,
      revision: this.revision,
      sourceRevision: this.sourceRevision,
      resolve: finish,
      retained,
    });
    // Reserve before any engine or settings callback can reenter.
    this.scopedSlot.reserve(operation);
    const owned = ():boolean => this.scopedRetrieval === operation && !operation.retired && !this.disposed
      && this.enabled && !this.paused && this.revision === operation.revision
      && this.sourceRevision === operation.sourceRevision && this.engine === engine
      && (!retained || this.retainedSessions.has(retained.session))
      && !this.sharedAuthorityTransition() && !abort.signal.aborted;
    const check = ():void => {
      remainingOperationMs(context);
      if (!owned()) throw new StandaloneError('SUPERSEDED');
    };
    const configBinding = ():string => {
      const pref = this.generationPort?.config();
      return JSON.stringify([pref?.state === 'configured' ? configDigest('generation',pref) : pref?.state ?? null,
        this.generationPort?.scopeId() ?? null]);
    };
    const retire = (code:string):void => this.retireScopedRetrieval(operation,code);
    operation.setTimeout(() => retire('TIMEOUT'), SCOPED_RETRIEVAL_TIMEOUT_MS);
    void (async()=>{
      try {
        check();
        const config = configBinding();check();
        const generation = engine.status().generationId;check();
        if (!generation) throw new StandaloneError('INDEX_UNAVAILABLE');
        const current = (lease:ChatScopeLease):void => {
          check();
          if (configBinding() !== config || engine.status().generationId !== generation
            || lease.snapshot.generationId !== generation || !lease.current()) throw new StandaloneError('SCOPE_CHANGED');
          check();
        };
        const lease = await engine.captureChatScope!(selection,abort.signal);
        current(lease);
        const response = await lease.search(request);
        current(lease);
        await lease.verify();
        current(lease);
        if (response.indexGenerationId !== generation || response.requestId !== request.requestId
          || response.requestedMode !== 'lexical' || response.executedMode !== 'lexical')
          throw new StandaloneError('SCOPE_CHANGED');
        const detached = structuredClone(response);current(lease);
        if (retained) {
          // Reserve the exact verified response and lease before publishing a
          // detached copy; the shared admission slot remains continuously owned.
          retained.lease=lease;
          retained.response=structuredClone(detached);
          retained.question=request.query;
          retained.check=()=>current(lease);
          retained.configuration=config;
          const entry=this.retainedSessions.get(retained.session);
          const scopeDigest=hash(JSON.stringify(lease.snapshot));
          const selected=retained.priorIds ?? [];
          const pref=this.generationPort?.config();
          if(entry?.history.length&&(pref?.state!=='configured'||!this.historyCompatible(entry,lease.snapshot,pref)))
            this.clearRetainedHistory(retained.session);
          current(lease);
          if (entry?.history.some(turn=>turn.scopeDigest!==scopeDigest || turn.configuration!==config
              || turn.generationId!==generation || turn.sourceRevision!==this.sourceRevision)) this.clearRetainedHistory(retained.session);
          const prior=selected.map(id=>entry?.history.find(turn=>turn.id===id));
          if (!entry || prior.some((turn):turn is undefined=>!turn)
            || prior.some(turn=>turn!.scopeDigest!==scopeDigest || turn!.configuration!==config
              || turn!.generationId!==generation || turn!.sourceRevision!==this.sourceRevision)) {
            this.clearRetainedHistory(retained.session);
            throw new StandaloneError('SCOPE_CHANGED');
          }
          retained.prior=Object.freeze(prior.map(turn=>Object.freeze({id:turn!.id,question:turn!.question,questionDigest:turn!.questionDigest})));
          this.retainedSessions.touch(retained.session, entry.history, Date.now());
        }
        finish({apiVersion:1,ok:true,value:detached});
      } catch(error) {
        if (!operation.retired) {
          const expired = deadlineFailure(context);
          const code=expired?.code ?? (error instanceof StandaloneError || error instanceof ProviderFailure
            ? error.code : 'INTERNAL_FAILURE');
          if (retained) retire(code); else finish(failure(code));
        }
      } finally {
        operation.finishWork();
        // A successful retained turn keeps the exact slot and elapsed deadline;
        // legacy retrieval-only callers still release immediately on settlement.
        if (!retained || operation.retired || !retained.response) {
          operation.clearTimeout();
          this.scopedSlot.release(operation);
        }
      }
    })();
    return Object.freeze({result,cancel:()=>retire('CANCELLED')});
  }
  private releaseRetiredScopedRetrieval(): void {
    this.scopedSlot.releaseRetired(this.retirement.running);
  }
  private retireScopedRetrieval(operation: ActiveScopedRetrieval, code: string): void {
    if (this.scopedRetrieval !== operation || operation.retired) return;
    this.revokeScopedRetrieval(operation,code);
    this.drainRetirements();
  }
  private revokeScopedRetrieval(operation = this.scopedRetrieval, code = 'SUPERSEDED'): void {
    if (!operation || this.scopedRetrieval !== operation || !operation.seal()) return;
    const reason=cancelActiveDeadline(operation.context);
    const result = failure(reason.code === 'TIMEOUT' ? 'TIMEOUT' : code);
    const retained = operation.retained;
    if (retained) {
      const finishRead=retained.finishRead;
      const rejectCredential=retained.rejectCredential, rejectPreview=retained.rejectPreview;
      this.generationCredential.revoke(retained.owner);
      retained.rejectCredential=undefined;retained.rejectPreview=undefined;retained.configuration=undefined;
      retained.question=undefined;retained.prior=undefined;retained.priorIds=undefined;
      this.clearRetainedGeneration(retained);
      retained.lease=undefined;retained.response=undefined;retained.check=undefined;retained.finishRead=undefined;
      finishRead?.(result);
      rejectCredential?.(new ProviderFailure(reason.code==='TIMEOUT' ? 'TIMEOUT' : 'CANCELLED'));
      rejectPreview?.(new ProviderFailure(reason.code==='TIMEOUT' ? 'TIMEOUT' : 'CANCELLED'));
    }
    operation.finish(result);
    // Logical retirement is complete; physical abort joins the shared ledger.
    this.enqueueRetirement({kind:'evidence',revision:operation.revision,owner:operation.abort,
      attempted:false,run:()=>operation.abort.abort()});
  }
  private async pump(): Promise<void> {
    if (
      this.notifying ||
      this.runtimeSettingsChanging ||
      this.publication.sharedResetDepth ||
      this.retirement.running ||
      this.publication.revokingSharedAuthority ||
      this.observers.hasLifecyclePending ||
      this.basicAuthorityFault ||
      this.basic.isActive ||
      !this.basic.hasPending
    )
      return;
    const job = this.basic.takePending();
    if (!job) return;
    if (this.disposed || job.revision !== this.revision || !this.engine) {
      job.resolve(failure('SUPERSEDED')); return;
    }
    if (!this.basic.start(job)) {
      job.resolve(failure('SUPERSEDED'));
      return;
    }
    let result: ApiResult<SearchResponse>;
    try {
      // Public callers must never receive references into immutable engine generations.
      const response = structuredClone(await this.engine.search(job.request));
      result = { apiVersion: 1, ok: true, value: response };
    } catch (error) { result = failure(error instanceof StandaloneError ? error.code : 'INTERNAL_FAILURE'); }
    if (!this.observeSourceScope() || job.revision !== this.revision || this.disposed) result = failure('SUPERSEDED');
    else {
      if (result.ok) this.basic.admitLexicalResult(job.revision, job.request, result.value);
      this.state = !result.ok ? { phase: 'error', message: result.error, response: null }
        : { phase: result.value.status === 'failed' ? 'error' : 'results', response: structuredClone(result.value),
          message: result.value.error ? safeCode(result.value.error)! : result.value.hits.length ? 'Verified at search time; checked again on open.' : 'No matching evidence.' };
      this.emit();
    }
    // Keep the active slot until publication finishes. A callback may have
    // superseded this result while receiving it.
    if (!this.observeSourceScope() || job.revision !== this.revision || this.disposed) result = failure('SUPERSEDED');
    this.basic.finish(job);
    job.resolve(result);
    void this.pump();
  }
  private port(role: EvidenceRole): RerankPort | undefined {
    return role === 'reranking' ? this.rerankPort : this.generationPort;
  }
  prepareRerank(): RerankPreview {
    if(this.selectedRerankPolicy())throw new ProviderFailure('NOT_READY');
    if(this.generationPolicyPreparation?.role==='reranking'||this.prepared.reranking?.credential||this.activeEvidence.reranking?.credential)
      throw new ProviderFailure('BUSY');
    return this.prepareEvidence('reranking');
  }
  createGenerationViewOwner():object {
    if (this.disposed) throw new ProviderFailure('NOT_READY');
    const owner=Object.freeze({});
    this.generationViews.add(owner);
    return owner;
  }
  private generationViewCurrent(owner:object):boolean {
    return !this.disposed && (owner===this.defaultGenerationView || this.generationViews.has(owner));
  }
  private ownsGenerationView(owner: object): boolean {
    return (
      this.prepared.generation?.credential?.viewOwner === owner ||
      this.activeEvidence.generation?.credential?.viewOwner === owner ||
      (this.generationTransition?.role === 'generation' &&
        this.generationTransition.viewOwner === owner)
    );
  }
  closeGenerationViewOwner(owner: object): void {
    if (!this.generationViews.delete(owner)) return;
    if (this.ownsGenerationView(owner)) this.cancelEvidence('generation');
    if (
      this.prepared.reranking?.credential?.viewOwner === owner ||
      this.activeEvidence.reranking?.credential?.viewOwner === owner ||
      (this.generationTransition?.role === 'reranking' &&
        this.generationTransition.viewOwner === owner)
    )
      this.cancelEvidence('reranking');
  }
  prepareGeneration(token:string,viewOwner:object=this.defaultGenerationView): RerankPreview {
    // The historical synchronous pilot cannot skip an admitted asynchronous
    // original-byte evaluation.
    if (this.selectedGenerationPolicy()) throw new ProviderFailure('NOT_READY');
    return this.prepareGenerationUnchecked(token,viewOwner);
  }
  /** The policy path is host-port-only and evaluates before returning a preview. */
  async prepareGenerationWithPolicy(token:string,viewOwner:object=this.defaultGenerationView):Promise<RerankPreview> {
    return this.preparePolicyEvidence('generation',token,viewOwner);
  }
  async prepareRerankWithPolicy(token:string,viewOwner:object=this.defaultGenerationView):Promise<RerankPreview> {
    return this.preparePolicyEvidence('reranking',token,viewOwner);
  }
  private async preparePolicyEvidence(
    role: EvidenceRole,
    token: string,
    viewOwner: object,
  ): Promise<RerankPreview> {
    const policy =
      role === 'generation' ? this.selectedGenerationPolicy() : this.selectedRerankPolicy();
    if (!policy) throw new ProviderFailure('NOT_READY');
    if (
      this.generationCredential.exclusiveBusy ||
      this.generationAdmissionDepth ||
      this.generationPolicyPreparation ||
      this.generationPolicyGate.busy ||
      this.generationTransition ||
      this.generationPreviewReading ||
      this.scopedRetrieval ||
      (role === 'reranking' &&
        (this.prepared.generation ||
          this.activeEvidence.generation ||
          (this.prepared.reranking?.credential &&
            this.prepared.reranking.credential.viewOwner !== viewOwner))) ||
      (role === 'generation' &&
        (this.prepared.reranking?.credential || this.activeEvidence.reranking?.credential))
    )
      throw new ProviderFailure('BUSY');
    if (
      !this.generationViewCurrent(viewOwner) ||
      this.sharedAuthorityTransition() ||
      this.roleRetirement(role)
    )
      throw new ProviderFailure('NOT_READY');
    if (!this.concreteAdmissionAvailable()) throw new ProviderFailure('BUSY');
    const preparation = this.optionalPolicyOperations.claimPreparation(role);
    let pending: PendingEvidencePreview | undefined;
    try {
      // Do not publish a credential-bearing policy preview before the exact
      // host binding exists.  An observer must only ever see a preview whose
      // synchronous currentness guard can validate its selected policy port.
      const preview =
        role === 'generation'
          ? this.prepareGenerationUnchecked(token, viewOwner, false)
          : this.prepareEvidence(role, token, viewOwner, false);
      pending = this.prepared[role];
      this.optionalPolicyOperations.bindPreparation(preparation, pending);
      if (pending) pending.policyPort = policy;
      const owns = () =>
        !!pending &&
        this.generationPolicyPreparation === preparation &&
        !preparation.abort.signal.aborted &&
        this.prepared[role] === pending &&
        pending.preview.sequence === preview.sequence &&
        this.revision === preview.revision &&
        !this.sharedAuthorityTransition() &&
        !this.disposed &&
        !!pending.credential &&
        pending.credential.viewOwner === viewOwner &&
        this.boundCredentialCurrent(pending.credential) &&
        this.evidencePreviewConfigurationCurrent(preview) &&
        this.profileCurrent(preview) &&
        (role === 'generation' ? this.selectedGenerationPolicy() : this.selectedRerankPolicy()) ===
          policy &&
        this.prepared[role] === pending &&
        this.revision === preview.revision &&
        !preparation.abort.signal.aborted;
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
      this.optionalPolicyOperations.bindPreparation(preparation, pending, context);
      const binding = await this.evaluatePolicy(preview, context, pending!.credential!, owns);
      if (!owns()) throw new ProviderFailure('CANCELLED');
      pending!.preview = Object.freeze({
        ...preview,
        policy: binding,
        expiresUnixMs: binding.deadlineUnixMs,
      }) as RerankPreview;
      pending!.policyContext = context;
      pending!.policyAbort = preparation.abort;
      this.previewExpiry.schedule(role, pending!, remainingOperationMs(context));
      if (this.currentPreview(role) !== pending) throw new ProviderFailure('CANCELLED');
      this.emitEvidence();
      // Evidence listeners are synchronous and may replace or revoke policy.
      // Recheck after publication before returning a usable preview capability.
      if (this.currentPreview(role) !== pending) throw new ProviderFailure('CANCELLED');
      return structuredClone(pending!.preview);
    } catch (error) {
      if (pending && this.prepared[role] === pending) this.cancelEvidence(role);
      throw error instanceof ProviderFailure ? error : new ProviderFailure('DISCLOSURE_DENIED');
    } finally {
      this.optionalPolicyOperations.releasePreparation(preparation);
    }
  }
  private prepareGenerationUnchecked(token:string,viewOwner:object,publish=true):RerankPreview {
    if (!this.generationViewCurrent(viewOwner)) throw new ProviderFailure('NOT_READY');
    if (this.scopedRetrieval || this.generationTransition || this.generationPreviewReading
      ||this.generationPolicyPreparation?.role==='reranking'||this.prepared.reranking?.credential||this.activeEvidence.reranking?.credential
      || (this.prepared.generation && !this.ownsGenerationView(viewOwner))) throw new ProviderFailure('BUSY');
    this.generationAdmissionDepth++;
    try { return this.prepareEvidence('generation',token,viewOwner,publish); }
    finally { this.generationAdmissionDepth--; }
  }
  /** Settings changes revoke admission itself, not just pending consent. */
  revokeRerankProfile(): void { this.rerankProfiles.revoke(); }
  private invalidateRerankProfile(): void {
    if (this.cancelEvidenceState('reranking')) this.notifyExpiry();
  }
  private currentRerankAdmission(config: ProviderConfig, scopeId: string): RerankAdmission {
    return this.rerankProfiles.current(config,scopeId);
  }
  private profileCurrent(preview: RerankPreview, checkConfig = true): boolean {
    if (preview.role !== 'reranking') return true;
    try {
      const port=this.rerankPort, config=checkConfig ? port?.config() : preview.config,
        scopeId=checkConfig ? port?.scopeId() : preview.scopeId;
      if (config?.state !== 'configured' || scopeId !== preview.scopeId) {
        this.rerankProfiles.revoke();return false;
      }
      const admission=this.currentRerankAdmission(config,scopeId);
      return admission.bindingDigest === preview.runtimeProfileBinding && admission.profileDigest === preview.runtimeProfileDigest;
    } catch { return false; }
  }
  private currentPreview(role: EvidenceRole, checkConfig = true): PendingEvidencePreview | undefined {
    if(!this.observeSourceScope())return undefined;
    const pending = this.prepared[role];
    const credentialRead=role==='generation'||!!pending?.credential;
    if(!pending||credentialRead&&this.generationPreviewReading)return undefined;
    // Unbound asynchronous preparation remains private, but a poll must not cancel it.
    if(!pending.preview.policy&&this.generationPolicyPreparation?.pending===pending)return undefined;
    if(credentialRead)this.generationPreviewReading=true;
    // performance.now covers elapsed execution (including delayed callbacks).
    // Linux desktop uptime includes suspend; wall time is only an additional
    // conservative expiry fence, never authority to extend an elapsed deadline.
    try {
      const notificationVersion=this.notificationVersion;
      const monotonic = performance.now(), boot = os.uptime(), wall = Date.now();
      if (Number.isFinite(monotonic) && monotonic >= pending.monotonicStartedMs
        && monotonic - pending.monotonicStartedMs < EVIDENCE_PREVIEW_TTL_MS
        && Number.isFinite(boot) && boot >= pending.bootStartedSeconds
        && boot < pending.bootStartedSeconds+EVIDENCE_PREVIEW_TTL_MS/1000
        && Number.isFinite(wall) && wall < pending.preview.expiresUnixMs
        && (pending.policyContext===undefined || remainingOperationMs(pending.policyContext)>0)
        && this.profileCurrent(pending.preview,checkConfig)
        && (role!=='generation'||!!pending.credential)
        && (!pending.credential||(!checkConfig||this.evidencePreviewConfigurationCurrent(pending.preview))
          &&this.boundCredentialCurrent(pending.credential))
        && this.policyPreviewCurrent(role,pending)
        && (!pending.preview.policy||this.notificationVersion===notificationVersion)
        && (!pending.credential||this.boundCredentialCurrent(pending.credential))
        && this.prepared[role] === pending && !this.disposed) return pending;
    } catch { /* An unavailable clock cannot authorize disclosure. */ }
    finally { if(credentialRead)this.generationPreviewReading=false; }
    this.expirePreview(role,pending);
    return undefined;
  }
  isEvidencePreviewCurrent(role: EvidenceRole, sequence: number,viewOwner?:object): boolean {
    const pending=this.currentPreview(role);
    return !!pending && pending.preview.sequence===sequence
      && (!pending.credential||viewOwner===undefined||pending.credential.viewOwner===viewOwner)
      &&this.prepared[role]===pending&&!this.disposed;
  }
  private clearPreview(role: EvidenceRole,consume=false,shared=false): boolean {
    const pending=this.prepared[role];
    const hadPreview = !!pending;
    if (!consume && pending?.credential) this.generationCredential.revoke(pending.credential.owner);
    this.preparedEvidence.retire(role, pending);
    this.previewExpiry.cancel(role);
    if(!consume&&pending){
      if(pending.policyContext)cancelActiveDeadline(pending.policyContext);
      const preparation=this.generationPolicyPreparation;
      if(preparation?.role===role&&preparation.pending===pending){
        if(preparation.context)cancelActiveDeadline(preparation.context);
        const owner=preparation.abort;
        this.enqueueRetirement({kind:shared?'evidence':'role',role,revision:pending.preview.revision,
          owner,attempted:false,run:()=>owner.abort()});
      }
    }
    return hadPreview;
  }
  private expirePreview(role: EvidenceRole, preview: PendingEvidencePreview): void {
    if (this.prepared[role] !== preview) return;
    this.clearPreview(role);
    const key = role === 'reranking' ? 'rerank' : 'generation';
    this.state = {...this.state,[key]:{phase:'error',error:'CANCELLED',hits:[]}};
    this.retireRoleAbort(role,undefined,false);
    this.notifyExpiry();
  }
  private evidencePreviewConfigurationCurrent(preview:RerankPreview):boolean {
    return preparedEvidencePreviewConfigurationCurrent(preview, this.port(preview.role));
  }
  /** This guard is intentionally synchronous: it is used while revoking a
   * preview and before notifying observers, so it must never dispatch work. */
  private policyPreviewCurrent(role:EvidenceRole,pending:PendingEvidencePreview):boolean {
    const binding=pending.preview.policy;
    // Policy preparation is private (and unobservable) until its binding is
    // installed. Historical attested previews have neither policy nor lease.
    if(!binding)return !(role==='generation'?this.selectedGenerationPolicy():this.selectedRerankPolicy());
    if(!pending.credential||binding.deadlineUnixMs!==pending.preview.expiresUnixMs
      ||binding.deadlineUnixMs!==pending.policyContext?.deadlineUnixMs)return false;
    try {
      // Re-read the selected port after the host check: a synchronous host
      // callback may revoke/reselect it, but it cannot authorize a stale port.
      if(role==='generation'){
        const port=this.selectedGenerationPolicy();
        const input=this.policyInput(pending.preview,pending.credential,binding.deadlineUnixMs,'generation');
        return !!port&&port===pending.policyPort&&binding.payloadDigest===input.payloadDigest&&binding.sourceDigest===generationPolicySourceDigest(input)
          &&binding.scopeBinding===input.scopeBinding&&port.current(input,binding)
          &&this.selectedGenerationPolicy()===port;
      }
      const port=this.selectedRerankPolicy();
      const input=this.policyInput(pending.preview,pending.credential,binding.deadlineUnixMs,'reranking');
      return !!port&&port===pending.policyPort&&binding.payloadDigest===input.payloadDigest&&binding.sourceDigest===generationPolicySourceDigest(input)
        &&binding.scopeBinding===input.scopeBinding&&port.current(input,binding)
        &&this.selectedRerankPolicy()===port;
    } catch { return false; }
  }
  private boundCredentialCurrent(binding:BoundGenerationCredential):boolean {
    return this.generationViewCurrent(binding.viewOwner)
      && this.generationCredential.current(binding.owner,binding.configuration,binding.stamp);
  }
  private policyInput<R extends EvidenceRole>(preview:RerankPreview, credential:BoundGenerationCredential, deadlineUnixMs:number,role:R):ProcessingPolicyInput<R> {
    const sources=preview.hits.map(hit=>Object.freeze({sourceId:hit.sourceId,sourceSha256:hit.sourceSha256,
      excerptDigest:hash(hit.originalExcerpt)}));
    if(preview.role!==role)throw new ProviderFailure('DISCLOSURE_DENIED');
    return Object.freeze({role,config:preview.config,scopeId:preview.scopeId,
      scopeBinding:hash(JSON.stringify([preview.revision,preview.sequence,preview.runtimeProfileBinding??null,preview.hits.map(hit=>[hit.indexGenerationId,hit.sourceId,hit.sourceSha256,hit.sourceLocators])])),
      scopeSources:uniquePolicySources(sources),ownerId:credential.stamp.hostId+':'+credential.stamp.epoch,hostId:credential.stamp.hostId,credentialEpoch:credential.stamp.epoch,
      deadlineUnixMs,payloadDigest:generationPolicyPayload(preview.query,preview.hits.map(hit=>({sourceId:hit.sourceId,
        sourceSha256:hit.sourceSha256,text:hit.originalExcerpt})),role),sources});
  }
  private async evaluatePolicy(preview:RerankPreview,context:CallContext,
    credential:BoundGenerationCredential,current:()=>boolean):Promise<GenerationPolicyBinding>{
    if(preview.role==='generation'){
      const port=this.selectedGenerationPolicy();if(!port)throw new ProviderFailure('DISCLOSURE_DENIED');
      return this.generationPolicyGate.evaluate(port,this.policyInput(preview,credential,context.deadlineUnixMs,'generation'),context,
        ()=>current()&&this.selectedGenerationPolicy()===port&&current());
    }
    const port=this.selectedRerankPolicy();if(!port)throw new ProviderFailure('DISCLOSURE_DENIED');
    return this.generationPolicyGate.evaluate(port,this.policyInput(preview,credential,context.deadlineUnixMs,'reranking'),context,
      ()=>current()&&this.selectedRerankPolicy()===port&&current());
  }
  private revokeGenerationTransition(role?: EvidenceRole): void {
    const transition = this.generationTransitions.cut(role);
    if (transition) this.generationCredential.revoke(transition.owner);
  }
  private prepareEvidence(
    role: EvidenceRole,
    token?: string,
    viewOwner: object = this.defaultGenerationView,
    publish = true,
  ): RerankPreview {
    if (this.generationCredential.exclusiveBusy) throw new ProviderFailure('BUSY');
    if (this.sharedAuthorityTransition() || this.roleRetirement(role))
      throw new ProviderFailure('NOT_READY');
    // Replacing consent is a single commit. In particular no observer can
    // prepare another preview between clearing the old timer and owning the new one.
    const transition =
      role === 'generation' || token !== undefined
        ? this.generationTransitions.claim({}, role, viewOwner)
        : undefined;
    const revision = this.revision;
    const removed = this.clearPreview(role);
    let changed = removed;
    try {
      const port = this.port(role),
        pref = port?.config();
      if (role === 'reranking' && pref?.state !== 'configured') this.rerankProfiles.revoke();
      if (!pref || pref.state === 'disabled') throw new ProviderFailure('DISABLED');
      if (pref.state !== 'configured') throw new ProviderFailure('CONFIG_INVALID');
      const config = pilotConfig(pref);
      const scopeId = port?.scopeId(),
        response = this.state.response;
      if (
        this.disposed ||
        !this.enabled ||
        this.paused ||
        this.activeEvidence.current(role) ||
        !isDigest(scopeId) ||
        !this.lastQuery.trim() ||
        !response ||
        response.status !== 'ok' ||
        response.executedMode !== 'lexical' ||
        !response.hits.length ||
        this.engine?.status().attachmentCoverage !== undefined ||
        response.hits.some((hit) =>
          hit.sourceLocators.some((loc) => loc.locatorKind !== 'markdown'),
        ) ||
        this.engine?.status().generationId !== response.indexGenerationId
      )
        throw new ProviderFailure('NOT_READY');
      if (
        response.hits.length > config.limits.maxCandidates ||
        Buffer.byteLength(this.lastQuery) +
          response.hits.reduce((n, hit) => n + Buffer.byteLength(hit.originalExcerpt), 0) >
          config.limits.maxInputBytes
      )
        throw new ProviderFailure('LIMIT_EXCEEDED');
      const admission =
        role === 'reranking' ? this.currentRerankAdmission(config, scopeId) : undefined;
      const monotonicStartedMs = performance.now();
      const bootStartedSeconds = os.uptime();
      const expiresUnixMs = Date.now() + EVIDENCE_PREVIEW_TTL_MS;
      if (![monotonicStartedMs, bootStartedSeconds, expiresUnixMs].every(Number.isFinite))
        throw new ProviderFailure('NOT_READY');
      let credential: BoundGenerationCredential | undefined;
      if (transition) {
        const configuration = configDigest(role, config);
        const nowScope = port?.scopeId(),
          now = port?.config();
        if (
          now?.state !== 'configured' ||
          configDigest(role, now) !== configuration ||
          nowScope !== scopeId ||
          this.generationTransition !== transition ||
          this.revision !== revision ||
          this.sharedAuthorityTransition() ||
          !this.generationViewCurrent(viewOwner)
        )
          throw new ProviderFailure('CANCELLED');
        const attempt = this.generationCredential.begin(transition.owner, configuration);
        credential = {
          owner: transition.owner,
          viewOwner,
          configuration,
          stamp: this.generationCredential.complete(attempt, token),
        };
      }
      const preview = structuredClone({
        role,
        sequence: ++this.sequence,
        revision: this.revision,
        expiresUnixMs,
        config,
        scopeId,
        query: this.lastQuery,
        hits: response.hits,
        ...(admission
          ? {
              runtimeProfileBinding: admission.bindingDigest,
              runtimeProfileDigest: admission.profileDigest,
            }
          : {}),
        ...(credential ? { credentialStamp: credential.stamp } : {}),
      });
      const pending = { preview, monotonicStartedMs, bootStartedSeconds, credential };
      this.claimPrepared(role, pending);
      this.previewExpiry.schedule(role, pending, EVIDENCE_PREVIEW_TTL_MS);
      changed = true;
      return structuredClone(preview);
    } catch (error) {
      if (
        role === 'reranking' &&
        !this.disposed &&
        !this.activeEvidence.current('reranking') &&
        error instanceof ProviderFailure &&
        error.code === 'NOT_READY' &&
        this.rerankPort?.config().state === 'configured'
      ) {
        this.state = { ...this.state, rerank: { phase: 'error', error: error.code, hits: [] } };
        changed = true;
      }
      throw error;
    } finally {
      if (transition && this.generationTransitions.release(transition)) {
        if (this.prepared[role]?.credential?.owner !== transition.owner)
          this.generationCredential.revoke(transition.owner);
      }
      if (changed && publish) this.emitEvidence();
    }
  }
  private revokeEvidence(): void {
    this.revokeGenerationTransition();
    for (const role of ['reranking','generation'] as const) {
      this.clearPreview(role,false,true);
      const active = this.activeEvidence.current(role);
      if (active) {
        if(active.credential)this.generationCredential.revoke(active.credential.owner);
        cancelActiveDeadline(active.context);
        const owner = active.abort;
        this.enqueueRetirement({kind:'evidence',role,revision:active.revision,owner,attempted:false,run:()=>owner.abort()});
      }
    }
    // All previews and both elapsed-time budgets are retired before any
    // physical callback. The same bounded ledger retains failed source work
    // and pinned evidence aborts; successful unrelated work cannot clear it.
    this.drainRetirements();
  }
  private roleRetirement(role: EvidenceRole): RetirementPinState | undefined {
    return this.retirement.find((item) => item.role === role);
  }
  private retireRoleAbort(role: EvidenceRole, active: ActiveEvidenceOperation | undefined, explicit: boolean): void {
    let item = this.roleRetirement(role);
    if (!item && active) {
      // A shared transition already owns this abort; do not retry it from a role callback.
      if (this.retirement.some((obligation) => obligation.owner === active.abort)) return;
      const owner = active.abort;
      const obligation: RetirementObligation = {
        kind: 'role',
        role,
        revision: active.revision,
        owner,
        run: () => owner.abort(),
        attempted: false,
      };
      // Only a ledger-owned callback may execute: terminal publication
      // observes that exact owner until its synchronous callback returns.
      if (!this.enqueueRetirement(obligation)) return;
      item = this.roleRetirement(role);
    }
    if (
      !item ||
      item.kind !== 'role' ||
      this.disposed ||
      item.running ||
      this.retirement.running ||
      (item.attempted && (!explicit || this.notifying || this.publication.revokingSharedAuthority))
    )
      return;
    const result = this.retirement.executeRole(role);
    this.reportRetirementResult(result);
    if (this.disposed) this.completeRetirementPublication();
  }
  /** All concrete callbacks use the same registered running ownership. */
  private reportRetirementResult(
    result: ReturnType<RetirementPinLedger<EvidenceRole>['executeRole']>,
  ): void {
    if (result?.succeeded === false) this.reportRetirementFailure(result.pin);
  }
  private reportRetirementFailure(item: RetirementPinState): void {
    console.warn('SEARCH_RETIREMENT_OBLIGATION_FAILED', item.kind);
    // Actual disposal fixes retry eligibility. A callback already running
    // at that cut is final on failure, as is any terminal attempt.
    if (this.terminalRetired && item.owner) console.warn('SEARCH_TERMINAL_RETIREMENT_FAILED');
  }
  // Role-local revocation and explicit cancellation use the same deadline
  // authority as the worker. A new pending preview is a distinct operation.
  private cancelEvidenceState(role: EvidenceRole, explicit = false): boolean {
    if (this.disposed) return false;
    const hadPreview = !!this.prepared[role];
    const active = this.activeEvidence.current(role);
    const revision = this.revision;
    this.revokeGenerationTransition(role);if(active?.credential)this.generationCredential.revoke(active.credential.owner);
    this.clearPreview(role);
    const key = role === 'reranking' ? 'rerank' : 'generation';
    const previous = this.state[key];
    const current = active?.revision === this.revision ? active : undefined;
    if (!hadPreview && !previous && !current) {
      const retiring = this.roleRetirement(role);
      this.retireRoleAbort(role,active,explicit);
      return !!retiring && !this.roleRetirement(role);
    }
    const error = current
      ? cancelActiveDeadline(current.context).code
      : !hadPreview && previous?.error === 'TIMEOUT' ? 'TIMEOUT' : 'CANCELLED';
    if (!hadPreview && previous?.phase === 'error' && previous.error === error) {
      // Keep historical standalone cancel notifications (and worker settlement),
      // but a listener cleaning up this same terminal snapshot is a no-op.
      this.retireRoleAbort(role,active,explicit);
      return this.ownsRevision(revision) && explicit && !this.notifying;
    }
    this.state = {...this.state,[key]:{phase:'error',error,hits:[]}};
    this.retireRoleAbort(role,active,explicit);
    return this.ownsRevision(revision);
  }
  private cancelEvidence(role: EvidenceRole): void {
    if (this.cancelEvidenceState(role,true)) this.emitEvidence();
  }
  cancelRerank(): void { this.cancelEvidence('reranking'); }
  cancelGeneration(viewOwner?:object): void {
    if(viewOwner===undefined || this.generationViewCurrent(viewOwner) && this.ownsGenerationView(viewOwner))
      this.cancelEvidence('generation');
  }
  rerankConfirmed(preview: RerankPreview, classification: 'synthetic' | 'public', token: string): Promise<void> {
    if(this.selectedRerankPolicy()||this.prepared.reranking?.credential)return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    return this.confirmEvidence('reranking',preview,classification,token);
  }
  rerankConfirmedWithPolicy(preview:RerankPreview,classification:'synthetic'|'public',viewOwner:object=this.defaultGenerationView):Promise<void>{
    if(this.generationAdmissionDepth||this.generationTransition||this.generationPreviewReading||this.generationPolicyPreparation||this.generationPolicyGate.busy||this.scopedRetrieval)
      return Promise.reject(new ProviderFailure('BUSY'));
    const pending=this.prepared.reranking;
    if(!pending?.preview.policy||!pending.credential||pending.credential.viewOwner!==viewOwner
      ||!this.generationViewCurrent(viewOwner)||preview.credentialStamp?.hostId!==pending.credential.stamp.hostId)
      return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    this.generationAdmissionDepth++;
    try{return this.confirmEvidence('reranking',preview,classification);}
    finally{this.generationAdmissionDepth--;}
  }
  generationConfirmed(preview: RerankPreview, classification: 'synthetic' | 'public',viewOwner:object=this.defaultGenerationView): Promise<void> {
    if (this.scopedRetrieval || this.generationTransition || this.generationPreviewReading || this.generationPolicyPreparation || this.generationPolicyGate.busy) return Promise.reject(new ProviderFailure('BUSY'));
    const binding=this.prepared.generation?.credential;
    // Foreign host/view attempts do not consume another owner's pending consent.
    if (this.selectedGenerationPolicy() && !this.prepared.generation?.preview.policy) return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    if (!this.generationViewCurrent(viewOwner) || !binding || binding.viewOwner!==viewOwner
      || preview?.credentialStamp?.hostId!==binding.stamp.hostId) return Promise.reject(new ProviderFailure('DISCLOSURE_DENIED'));
    this.generationAdmissionDepth++;
    try { return this.confirmEvidence('generation',preview,classification); }
    finally { this.generationAdmissionDepth--; }
  }
  private async confirmEvidence(
    role: EvidenceRole,
    preview: RerankPreview,
    classification: 'synthetic' | 'public',
    token?: string,
  ): Promise<void> {
    if (this.generationCredential.exclusiveBusy) throw new ProviderFailure('BUSY');
    if (this.sharedAuthorityTransition() || this.roleRetirement(role))
      throw new ProviderFailure('DISCLOSURE_DENIED');
    const prior = this.prepared[role];
    const pending = this.currentPreview(role, false);
    if (!pending)
      throw new ProviderFailure(
        prior?.preview.policy &&
          prior.preview.sequence === preview?.sequence &&
          prior.preview.revision === preview?.revision
          ? 'CANCELLED'
          : 'DISCLOSURE_DENIED',
      );
    const { preview: approved, credential } = pending;
    const transition = credential
      ? this.generationTransitions.claim(credential.owner, role, credential.viewOwner)
      : undefined;
    this.clearPreview(role, true);
    const retireCredential = (): void => {
      if (credential) {
        if (transition) this.generationTransitions.release(transition);
        this.generationCredential.revoke(credential.owner);
      }
    };
    try {
      const port = this.port(role);
      if (
        !port ||
        this.activeEvidence.current(role) ||
        !['synthetic', 'public'].includes(classification) ||
        (role === 'reranking' && classification !== 'synthetic') ||
        JSON.stringify(approved) !== JSON.stringify(preview)
      ) {
        retireCredential();
        this.emitEvidence();
        throw new ProviderFailure('DISCLOSURE_DENIED');
      }
      const generationPolicy = role === 'generation' ? this.selectedGenerationPolicy() : undefined;
      const rerankPolicy = role === 'reranking' ? this.selectedRerankPolicy() : undefined;
      const policyPort = generationPolicy ?? rerankPolicy;
      if (
        !!approved.policy !== !!policyPort ||
        (approved.policy && (!credential || policyPort !== pending.policyPort))
      )
        throw new ProviderFailure('DISCLOSURE_DENIED');
      let operation: ActiveEvidenceOperation | undefined;
      const current = (): boolean => {
        const config = port.config();
        return (
          !this.disposed &&
          this.enabled &&
          !this.paused &&
          this.revision === approved.revision &&
          this.profileCurrent(approved) &&
          port.scopeId() === approved.scopeId &&
          config.state === 'configured' &&
          configDigest(role, config) === configDigest(role, approved.config) &&
          this.engine?.status().generationId === this.state.response?.indexGenerationId &&
          this.state.response?.indexGenerationId === approved.hits[0]?.indexGenerationId &&
          (!credential ||
            (this.evidencePreviewConfigurationCurrent(approved) &&
              this.boundCredentialCurrent(credential) &&
              (operation
                ? this.activeEvidence.current(role) === operation
                : this.generationTransition === transition))) &&
          (role === 'generation'
            ? this.selectedGenerationPolicy()
            : this.selectedRerankPolicy()) === policyPort &&
          this.policyPreviewCurrent(role, pending) &&
          (!credential ||
            (this.boundCredentialCurrent(credential) &&
              (operation
                ? this.activeEvidence.current(role) === operation
                : this.generationTransition === transition))) &&
          this.revision === approved.revision &&
          !this.disposed &&
          !this.sharedAuthorityTransition()
        );
      };
      if (!current()) {
        retireCredential();
        this.emitEvidence();
        throw new ProviderFailure('CANCELLED');
      }
      const admission =
        role === 'reranking'
          ? this.currentRerankAdmission(approved.config, approved.scopeId)
          : undefined;
      const abort = pending.policyAbort ?? new AbortController();
      const key = role === 'reranking' ? 'rerank' : 'generation';
      const context =
        pending.policyContext ??
        bindActiveDeadline(
          { signal: abort.signal, deadlineUnixMs: Date.now() + approved.config.limits.timeoutMs },
          approved.config.limits.timeoutMs,
        );
      const { deadlineUnixMs } = context;
      if (credential && (this.generationTransition !== transition || !current()))
        throw new ProviderFailure('CANCELLED');
      // Recheck local admission after effectful configuration/profile/credential
      // callbacks and before claiming the role slot. A prepared policy owner may
      // be transferred, never counted twice or substituted for a competing owner.
      if (
        this.sharedAuthorityTransition() ||
        this.revision !== approved.revision ||
        this.activeEvidence.current(role) ||
        this.roleRetirement(role)
      )
        throw new ProviderFailure('CANCELLED');
      if (!this.concreteAdmissionAvailable(abort)) throw new ProviderFailure('BUSY');
      operation = { abort, context, revision: approved.revision, credential };
      if (!this.activeEvidence.claim(role, operation)) throw new ProviderFailure('CANCELLED');
      if (transition) this.generationTransitions.release(transition);
      this.state = { ...this.state, [key]: { phase: 'running', error: null, hits: [] } };
      try {
        this.emitEvidence();
        if (!current()) throw new ProviderFailure('CANCELLED');
        const policyCheck = policyPort
          ? () => this.evaluatePolicy(approved, context, credential!, current)
          : undefined;
        const capturedToken = credential
          ? this.generationCredential.secret(
              credential.owner,
              credential.configuration,
              credential.stamp,
            )
          : token!;
        const hits = await dispatchConfirmedEvidence({
          role,
          preview: approved,
          classification,
          token: capturedToken,
          context,
          deadlineUnixMs,
          verify: (hit) => port.verify(hit),
          current,
          policyCheck,
          admission,
          runners: { reranking: this.reranker, generation: this.generator },
        });
        if (this.revision === approved.revision && !this.disposed) {
          const valid = current();
          remainingOperationMs(context);
          if (!valid) throw new ProviderFailure('CANCELLED');
          if (
            this.activeEvidence.current(role) !== operation ||
            this.revision !== approved.revision ||
            this.disposed
          )
            return;
          // Retire the operation before notifying listeners: a reentrant cancel
          // now concerns a completed result, not a still-running deadline.
          this.activeEvidence.settles(role, operation);
          if (credential) this.generationCredential.revoke(credential.owner);
          this.state = { ...this.state, [key]: { phase: 'results', error: null, hits } };
          this.emitEvidence();
        }
      } catch (error) {
        error = deadlineFailure(context) ?? error;
        if (
          this.activeEvidence.current(role) === operation &&
          this.revision === approved.revision &&
          !this.disposed
        ) {
          this.activeEvidence.settles(role, operation);
          if (credential) this.generationCredential.revoke(credential.owner);
          this.state = {
            ...this.state,
            [key]: {
              phase: 'error',
              error: error instanceof ProviderFailure ? error.code : 'NOT_READY',
              hits: [],
            },
          };
          this.emitEvidence();
        }
      } finally {
        this.activeEvidence.settles(role, operation);
      }
    } finally {
      retireCredential();
    }
  }
  async open(index: number, expected?: EvidenceHit): Promise<ApiResult<null>> {
    const hit = this.state.response?.hits[index];
    if (this.basicNavigationTransition() || !this.enabled || !hit || !Number.isInteger(index)
      || expected && JSON.stringify(expected) !== JSON.stringify(hit)) return failure('NAVIGATION_REJECTED');
    const revision = this.revision;
    try {
      await this.navigate(structuredClone(hit));
      return this.disposed || this.revision !== revision
        ? failure('SUPERSEDED') : { apiVersion: 1, ok: true, value: null };
    }
    catch {
      if (this.disposed || this.revision !== revision) return failure('SUPERSEDED');
      this.message('NAVIGATION_REJECTED');
      return failure('NAVIGATION_REJECTED');
    }
  }
  async openRelatedCard(index:number,cardIndex:number,expected?:EvidenceHit):Promise<ApiResult<null>>{
    const hit=this.state.response?.hits[index],engine=this.engine,revision=this.revision;
    const ref=hit?.linkedCards?.[cardIndex];
    if(this.basicNavigationTransition()||!this.enabled||!hit||!ref||!engine?.verifyRelatedCard
      ||!Number.isInteger(index)||!Number.isInteger(cardIndex)
      ||expected&&JSON.stringify(expected)!==JSON.stringify(hit))return failure('NAVIGATION_REJECTED');
    const exact=structuredClone(hit),card=structuredClone(ref);
    const current=()=>{if(this.disposed||this.revision!==revision||this.engine!==engine||this.basicNavigationTransition())
      throw new StandaloneError('NAVIGATION_REJECTED');};
    try{
      current();const target=await engine.verifyRelatedCard(exact,card);current();
      await this.navigate(target,{current,verify:async()=>{current();await engine.verifyRelatedCard!(exact,card);current();}});
      current();return {apiVersion:1,ok:true,value:null};
    }catch{
      if(this.disposed||this.revision!==revision)return failure('SUPERSEDED');
      this.message('NAVIGATION_REJECTED');return failure('NAVIGATION_REJECTED');
    }
  }
  control(action: 'pause' | 'cancel' | 'resume' | 'rebuild', retireHost?: RetirementTarget): ApiResult<{ cancelled: boolean | null }> {
    if (this.disposed) return failure('DISABLED');
    if (
      this.publication.sharedResetDepth ||
      this.retirement.running ||
      this.publication.revokingSharedAuthority
    )
      return failure('SUPERSEDED');
    if (this.explicitRetirementPending || (action === 'rebuild' && this.sharedOptionalRetirementPending)) {
      // Rebuild is the explicit source-freshness recovery action; ordinary
      // search, settings changes and observer publication cannot retry it.
      if (
        action !== 'rebuild' ||
        this.notifying ||
        this.retirement.sourceRunning ||
        this.source.hasActiveDrains ||
        this.source.hasDrainFailure ||
        this.retirement.overflow
      )
        return failure('INTERNAL_FAILURE');
      const revision = this.revision + 1;
      this.transitionSourceRetirement(true);
      if (this.disposed || this.revision !== revision) return failure('SUPERSEDED');
      if (this.sharedAuthorityFault || this.sharedOptionalRetirementPending) return failure('INTERNAL_FAILURE');
    }
    if (this.runtimeSettingsChanging) return failure('SUPERSEDED');
    if (!this.enabled || !this.engine) return failure('DISABLED');
    if (this.sharedAuthorityFault && this.publication.pendingHostRetirement && this.notifying)
      return failure('INTERNAL_FAILURE');
    const engine = this.engine, revision = this.revision + 1;
    try { this.invalidateState(true, false, retireHost, true); }
    catch { return failure('INTERNAL_FAILURE'); }
    // The initial shared invalidation is synchronous. Do not execute a stale
    // control command after an observer supersedes its revision or detaches.
    if (this.disposed || this.revision !== revision || this.engine !== engine) return failure('SUPERSEDED');
    if (this.sharedAuthorityFault) return failure('INTERNAL_FAILURE');
    try {
      const pause = action === 'pause' || action === 'cancel';
      const cancelled = pause ? engine.cancel() : (engine[action](), null);
      if (this.disposed || this.revision !== revision || this.engine !== engine) return failure('SUPERSEDED');
      this.paused = pause;
      this.emit();
      if (this.disposed || this.revision !== revision || this.engine !== engine) return failure('SUPERSEDED');
      return { apiVersion: 1, ok: true, value: { cancelled } };
    } catch { return failure('INTERNAL_FAILURE'); }
  }
  /** Commit the terminal snapshot without calling host teardown or observers.
   * The plugin seals all sibling authorities before any cancellation callback. */
  sealTerminal(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.source.retireSeal();
    this.retainedSessions.clear();
    this.generationCredential.seal();
    this.revokeGraphOperation();
    this.revokeScopedRetrieval();
    this.engine = undefined;
    this.basic.reset(failure('SUPERSEDED'));
    this.state = {phase:'idle',message:'Results cleared; search to verify current sources.',response:null};
    this.clearPreview('reranking',false,true); this.clearPreview('generation',false,true);
    this.observers.clearEvidence();
    this.rerankProfiles.revoke();
  }
  dispose(): void {
    this.sealTerminal();
    if (this.terminalRetired) return;
    this.terminalRetired = true;
    // Abort can synchronously invoke listeners; every old publication right
    // and both consent capabilities have already been revoked.
    // Terminal disposal stops source-owner processing but must still attempt
    // both pinned evidence aborts, even if unload reenters an active wave.
    this.retirement.prepareTerminal();
    this.reserveRetirementPublication();
    try { this.revokeEvidence(); }
    finally { this.completeRetirementPublication(); }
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
