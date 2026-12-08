import {
  StandaloneError,
  markdownGeneration,
  validateRequest,
  type IndexGeneration,
  type SearchRequest,
  type SearchResponse,
  type EvidenceHit,
} from './contracts';
import type { AttachmentPort } from './attachment-port';
import type { AttachmentCardRef, AttachmentLinkResolver } from './attachment-cards';
import {
  verifyAttachmentHit,
  verifyRelatedCard,
  type NavigationPorts,
} from './attachment-navigation';
import type { MarkdownParser } from './worker';
import type { PolicyHost, PolicyEnvelope } from '../ai/processing-policy';
import type { CallContext } from '../ai/contracts';
import { type PolicyMetadataProof } from './shared';
import type { SourceProvider } from './source';
import type { GenerationStore } from './storage';
import {
  liveRevocationSignal,
  type HardSearchScope,
  type RevocableHardSearchScope,
} from './hard-search-scope';
import { GraphOperationOwner } from './graph-operation-owner';
import type { GraphScopeLease } from './graph-lifecycle';
import { captureLocalGraphQuery } from './graph-query-execution';
import type { LocalGraphLease, LocalGraphResult } from './graph-retrieval';
import { EngineLifecycle } from './engine-lifecycle';
import {
  GenerationReconciliationState,
  type ActiveGeneration,
} from './generation-reconciliation-state';
import { captureDenseCorpus as captureDenseCorpusLease } from './dense-corpus';
import { captureChatScope } from './chat-scope-execution';
import {
  previewPolicyMetadata,
  evaluateProcessingPolicy,
  type PolicyOperationPorts,
} from './policy-operation-execution';
import { LocalReadSettlementOwner } from './local-read-settlement';
import { executeLexicalQuery } from './lexical-query-execution';

export type {
  AttachmentCoverage,
  EngineState,
  SelectedCorpus,
  ChatScopeLease,
} from './engine-contracts';
import type { EngineState, SelectedCorpus, ChatScopeLease } from './engine-contracts';

const yieldToHost = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export class StandaloneEngine {
  private readonly reconciliation = new GenerationReconciliationState();
  private readonly lifecycle: EngineLifecycle;
  // One shared physical slot for parser-backed local policy/graph operations.
  private readonly localReads = new LocalReadSettlementOwner();
  private readonly graph: GraphOperationOwner;
  private readonly hardSearchScope: HardSearchScope | undefined;
  private scopeRetired = false;
  private readonly revocableScope: boolean;
  private readonly sourceRetirementSignal: AbortSignal | undefined;
  constructor(
    private readonly provider: SourceProvider,
    store: GenerationStore,
    private readonly parser: MarkdownParser,
    private readonly yieldJob: () => Promise<void> = yieldToHost,
    private readonly now: () => number = Date.now,
    private readonly attachments?: AttachmentPort,
    private readonly resolveAttachmentLink?: AttachmentLinkResolver,
  ) {
    this.graph = new GraphOperationOwner({
      provider,
      parser,
      getYieldJob: () => this.yieldJob,
      scopeCurrent: () => this.scopeCurrent(),
      scopeSealCurrent: () => this.scopeSealCurrent(),
      generation: () => this.generation,
      attachmentMode: () => !!this.attachments,
      stopped: () => this.lifecycle.stopped,
      paused: () => this.lifecycle.paused,
      ready: () =>
        !this.lifecycle.stopped &&
        !this.lifecycle.paused &&
        this.lifecycle.state.status === 'ready' &&
        !this.lifecycle.work &&
        !this.reconciliation.hasPendingWork,
      publicationUncertain: () => this.lifecycle.publicationUncertain(),
      localReadBusy: () => this.localReads.busy(),
      reserveLocalRead: (physical) => this.reserveLocalRead(physical),
      hintsCurrent: (hints) => {
        const expected = this.reconciliation.versionHints;
        return (
          expected !== null &&
          hints.length === expected.length &&
          hints.every((hint, i) => hint === expected[i])
        );
      },
      markVerified: () => {
        this.reconciliation.verifiedAt = this.now();
      },
      reconcile: () => this.reconcile(),
    });
    if (provider.rootId !== store.rootId) throw new StandaloneError('VAULT_IDENTITY_CHANGED');
    this.hardSearchScope = provider.hardSearchScope;
    this.revocableScope = !!this.hardSearchScope && 'current' in this.hardSearchScope;
    this.sourceRetirementSignal = this.revocableScope
      ? (this.hardSearchScope as RevocableHardSearchScope).retirementSignal
      : undefined;
    this.lifecycle = new EngineLifecycle(
      {
        provider,
        store,
        parser,
        attachments,
        hardScope: this.hardSearchScope,
        scopeCurrent: () => this.scopeCurrent(),
        requireScope: () => this.requireScope(),
        scopeRetired: () => this.scopeRetired,
        retireGraph: () => this.graph.retire(),
        requestReconcile: () => this.reconcile(),
        yieldJob: () => this.yieldJob(),
        now: () => this.now(),
      },
      this.reconciliation,
      this.localReads,
    );
  }
  private get generation(): ActiveGeneration | null {
    return this.reconciliation.generation;
  }
  private get revision(): number {
    return this.reconciliation.currentRevision;
  }
  status(): EngineState {
    this.scopeCurrent();
    return structuredClone(this.lifecycle.state);
  }
  /** Observe the existing scope at controller publication/presentation cuts. */
  sourceScopeCurrent(): boolean {
    return this.scopeCurrent();
  }
  /** Passive observation of the exact native revocation signal; no host callback. */
  sourceScopeSealCurrent(): boolean {
    return (
      !this.scopeRetired &&
      (!this.revocableScope || liveRevocationSignal(this.sourceRetirementSignal))
    );
  }
  /** The source owner is the only scope authority. Retirement is irreversible. */
  private retireScope(): false {
    if (!this.scopeRetired) {
      this.scopeRetired = true;
      this.reconciliation.abortAttachmentRun();
      this.reconciliation.clearForScopeRetirement();
      this.lifecycle.recordState('unavailable', 'SEARCH_SCOPE_INVALID');
    }
    return false;
  }
  /** No host access: the existing native owner's irreversible event seal. */
  private scopeSealCurrent(): boolean {
    return this.sourceScopeSealCurrent() || this.retireScope();
  }
  /** Effectful observation also detects a missed native configuration event. */
  private scopeCurrent(): boolean {
    if (!this.scopeSealCurrent()) return false;
    if (!this.revocableScope) return true;
    const scope = this.hardSearchScope as RevocableHardSearchScope;
    try {
      if (
        typeof scope.current === 'function' &&
        scope.current() === true &&
        this.scopeSealCurrent()
      )
        return true;
    } catch {
      /* malformed or unavailable host authority denies */
    }
    return this.retireScope();
  }
  private requireScope(): void {
    if (!this.scopeCurrent()) throw new StandaloneError('SEARCH_SCOPE_INVALID');
  }
  start(): Promise<void> {
    return this.lifecycle.start();
  }
  changed(path?: string): void {
    this.lifecycle.changed(path);
  }
  reconcile(): void {
    this.changed();
  }
  rebuild(): void {
    this.lifecycle.resume();
  }
  cancel(): boolean {
    return this.lifecycle.cancel();
  }
  resume(): void {
    this.lifecycle.resume();
  }
  whenIdle(): Promise<void> {
    return this.lifecycle.whenIdle();
  }
  /** Separate physical drain from callback-bearing logical publication.
   * A callback may reenter synchronously or queue a revocation microtask.
   * Keep admission through that callback and publish directly from a later,
   * callback-free authority check (no adopted success/catch forwarding chain).
   * Revocation after the direct resolve is a consumer-side lease boundary. */
  private settleLocalPolicy<T>(
    physical: Promise<unknown>,
    outcome: Promise<T>,
    prepare: (value: T) => void,
    observePublication: (value: T) => void,
    confirm: (value: T) => void,
    normalize: (error: unknown) => unknown,
  ): Promise<T> {
    return this.localReads.settle(
      physical,
      outcome,
      prepare,
      observePublication,
      confirm,
      normalize,
      () => this.scopeCurrent(),
      () => this.lifecycle.scheduleAfterPhysicalRelease(),
      () => this.lifecycle.schedulePendingLocalWork(),
    );
  }
  private reserveLocalRead(physical: Promise<unknown>): void {
    this.localReads.reserve(
      physical,
      () => this.scopeCurrent(),
      () => this.lifecycle.scheduleAfterPhysicalRelease(),
    );
  }
  private policyPorts(): PolicyOperationPorts {
    return {
      provider: this.provider,
      parser: this.parser,
      scopeCurrent: () => this.scopeCurrent(),
      scopeSealCurrent: () => this.scopeSealCurrent(),
      admissionBusy: () => this.lifecycle.localAdmissionBusy(),
      revision: () => this.revision,
      liveAt: (revision) =>
        this.scopeSealCurrent() &&
        !this.lifecycle.stopped &&
        !this.lifecycle.paused &&
        this.revision === revision,
      revocableScope: this.revocableScope,
      sourceRetirementSignal: this.sourceRetirementSignal,
      settle: (physical, outcome, prepare, observePublication, confirm, normalize) =>
        this.settleLocalPolicy(physical, outcome, prepare, observePublication, confirm, normalize),
    };
  }
  previewPolicyMetadata(
    path: string,
    current: () => boolean,
    requireOriginalProof = false,
    authority?: AbortSignal,
  ): Promise<PolicyMetadataProof> {
    return previewPolicyMetadata(
      this.policyPorts(),
      path,
      current,
      requireOriginalProof,
      authority,
    );
  }
  evaluateProcessingPolicy(host: PolicyHost, context: CallContext): Promise<PolicyEnvelope> {
    return evaluateProcessingPolicy(this.policyPorts(), host, context);
  }
  processingPolicyDrain(): Promise<void> {
    const observe = () => {
      this.scopeCurrent();
    };
    return this.localReads.drain().then(observe, observe);
  }
  /** Explicit internal host configuration. Invalid or null input revokes the
   * prior graph; ordinary lexical search is unchanged. */
  configureGraph(input: unknown): void {
    this.graph.configureGraph(input);
  }
  captureGraphScope(input: unknown, signal: AbortSignal): GraphScopeLease {
    return this.graph.captureGraphScope(input, signal);
  }
  /** Internal graph-only retrieval uses the same scope/generation/physical
   * authority as projection reads. No AI evidence or implicit mode fallback. */
  async retrieveLocalGraph(input: unknown, signal: AbortSignal): Promise<LocalGraphResult> {
    try {
      const lease = this.captureLocalGraph(input, signal);
      const result = await lease.read();
      if (!lease.current())
        throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
      return result;
    } catch (error) {
      if (!this.scopeCurrent())
        throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
      throw error;
    }
  }
  captureLocalGraph(input: unknown, signal: AbortSignal): LocalGraphLease {
    return captureLocalGraphQuery(
      {
        graph: this.graph,
        scopeCurrent: () => this.scopeCurrent(),
        search: (request) => this.search(request),
        provider: this.provider,
        parser: this.parser,
        getYieldJob: () => this.yieldJob,
      },
      input,
      signal,
    );
  }
  /** Both consumers capture the same generation authority after their own
   * selector validation. Neither has a publication or independent read slot. */
  private captureConsumerGeneration(signal: AbortSignal): {
    generation: IndexGeneration | null;
    currentAfterScope(): boolean;
  } {
    const gen = this.generation,
      revision = this.revision;
    if (this.attachments || (gen && !markdownGeneration(gen)))
      throw new StandaloneError('CAPABILITY_UNAVAILABLE');
    return {
      generation: gen,
      currentAfterScope: () =>
        !signal.aborted &&
        !this.lifecycle.stopped &&
        !this.lifecycle.paused &&
        this.revision === revision &&
        this.generation === gen &&
        gen !== null &&
        this.lifecycle.state.status === 'ready' &&
        !this.lifecycle.work &&
        !this.lifecycle.publicationUncertain(),
    };
  }
  /** Complete explicit selection, independent of search query and Top-K. */
  async captureDenseCorpus(
    paths: readonly string[],
    limit: number,
    signal: AbortSignal,
  ): Promise<SelectedCorpus> {
    this.scopeCurrent();
    return captureDenseCorpusLease(
      {
        provider: this.provider,
        scopeCurrent: () => this.scopeCurrent(),
        capture: () => {
          const captured = this.captureConsumerGeneration(signal);
          return {
            generation: captured.generation,
            current: () => this.scopeCurrent() && captured.currentAfterScope(),
          };
        },
      },
      paths,
      limit,
      signal,
    );
  }
  /** Capture explicit membership on the same authenticated lexical generation. */
  captureChatScope(input: unknown, signal: AbortSignal): Promise<ChatScopeLease> {
    return captureChatScope(
      {
        provider: this.provider,
        scopeCurrent: () => this.scopeCurrent(),
        capture: () => this.captureConsumerGeneration(signal),
        search: (request) => this.search(request),
      },
      input,
      signal,
    );
  }
  search(input: unknown): Promise<SearchResponse> {
    try {
      this.scopeCurrent();
      validateRequest(input);
      const req: SearchRequest = input.range ? structuredClone(input) : input;
      const captured = this.reconciliation.capture();
      const visibilityFailure = (): string | null =>
        !this.scopeCurrent()
          ? 'SEARCH_SCOPE_INVALID'
          : this.lifecycle.stopped
            ? 'LIFECYCLE_INVALID'
            : this.lifecycle.publicationUncertain()
              ? 'INDEX_PUBLICATION_UNCERTAIN'
              : this.generation === null
                ? (this.lifecycle.state.error ?? 'INDEX_UNAVAILABLE')
                : null;
      return executeLexicalQuery(req, captured, {
        provider: this.provider,
        attachments: this.attachments,
        resolveAttachmentLink: this.resolveAttachmentLink,
        segmentedStore: () => this.lifecycle.segmentedStore,
        hardAllows: (path) => !this.hardSearchScope || this.hardSearchScope.allows(path),
        requireScope: () => this.requireScope(),
        sourceScopeCurrent: () => this.scopeCurrent(),
        stopped: () => this.lifecycle.stopped,
        current: () => this.scopeCurrent() && !this.lifecycle.stopped,
        visibleFailure: visibilityFailure,
        snapshotCurrent: () =>
          this.reconciliation.isCurrent(captured.generation, captured.revision),
        generationIdentityCurrent: () => this.generation === captured.generation,
        unavailableAttachments: () => this.reconciliation.unavailableAttachments,
        attachmentAdmissionDeferred: () => this.reconciliation.attachmentAdmissionDeferred,
        previousHints: () => this.reconciliation.versionHints,
        verifiedAt: () => this.reconciliation.verifiedAt,
        now: () => this.now(),
        state: () => this.lifecycle.state,
        busy: () => this.lifecycle.work !== null,
        requestReconcile: () => this.reconcile(),
        canReconcile: () =>
          !this.lifecycle.stopped && !this.lifecycle.paused && !this.lifecycle.work,
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }
  private navigationPorts(): NavigationPorts {
    return {
      provider: this.provider,
      attachments: this.attachments,
      resolveAttachmentLink: this.resolveAttachmentLink,
      segmentedStore: () => this.lifecycle.segmentedStore,
      hardScope: this.hardSearchScope,
      capture: () => this.reconciliation.capture(),
      current: (captured) =>
        this.scopeCurrent() &&
        !this.lifecycle.stopped &&
        !this.reconciliation.attachmentAdmissionDeferred &&
        this.reconciliation.isCurrent(captured.generation, captured.revision) &&
        !this.lifecycle.publicationUncertain(),
    };
  }
  verifyAttachmentHit(input: EvidenceHit): Promise<void> {
    return verifyAttachmentHit(this.navigationPorts(), input);
  }
  verifyRelatedCard(hit: EvidenceHit, ref: AttachmentCardRef): Promise<EvidenceHit> {
    return verifyRelatedCard(
      {
        ...this.navigationPorts(),
        verifyAttachmentHit: (evidence) => this.verifyAttachmentHit(evidence),
      },
      hit,
      ref,
    );
  }
  close(): Promise<void> {
    return this.lifecycle.close();
  }
}
