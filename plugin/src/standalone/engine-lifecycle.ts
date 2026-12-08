import {
  BOUNDS,
  StandaloneError,
  validPath,
  validDocumentPath,
  markdownGeneration,
  type IndexGeneration,
} from './contracts';
import type { AttachmentPort } from './attachment-port';
import type { EngineState } from './engine-contracts';
import { projectEngineState } from './engine-state';
import type { GenerationReconciliationState } from './generation-reconciliation-state';
import type { HardSearchScope } from './hard-search-scope';
import type { LocalReadSettlementOwner } from './local-read-settlement';
import { admitLoadedGeneration } from './reconciliation-publication';
import { executeReconciliation, standaloneErrorCode } from './reconciliation-execution';
import { SegmentedGenerationStore, type SegmentedGeneration } from './segmented-generation';
import type { SourceProvider } from './source';
import type { GenerationStore } from './storage';
import type { MarkdownParser } from './worker';

type LifecyclePorts = Readonly<{
  provider: SourceProvider;
  store: GenerationStore;
  parser: MarkdownParser;
  attachments?: AttachmentPort;
  hardScope: HardSearchScope | undefined;
  scopeCurrent(): boolean;
  requireScope(): void;
  scopeRetired(): boolean;
  retireGraph(): void;
  requestReconcile(): void;
  yieldJob(): Promise<void>;
  now(): number;
}>;

/** Owns the engine's exact lifecycle flags, physical reconciliation reservation
 * and status projection. Generation/dirty work and local read settlement
 * remain with their existing owners; scope authority is observed, not copied. */
export class EngineLifecycle {
  private segmented: SegmentedGenerationStore | null = null;
  private projected: EngineState = {
    status: 'unavailable',
    generationId: null,
    sources: 0,
    records: 0,
    error: null,
    maintenanceWarning: null,
    busy: false,
  };
  private pendingRun: Promise<void> | null = null;
  private sealed = false;
  private suspended = false;
  private initialized = false;

  constructor(
    private readonly ports: LifecyclePorts,
    private readonly reconciliation: GenerationReconciliationState,
    private readonly localReads: LocalReadSettlementOwner,
  ) {}

  get segmentedStore(): SegmentedGenerationStore | null {
    return this.segmented;
  }
  get state(): Readonly<EngineState> {
    return this.projected;
  }
  get work(): Promise<void> | null {
    return this.pendingRun;
  }
  get stopped(): boolean {
    return this.sealed;
  }
  get paused(): boolean {
    return this.suspended;
  }

  publicationUncertain(): boolean {
    return this.segmented?.isPublicationUncertain() ?? this.ports.store.isPublicationUncertain();
  }
  recordState(status: EngineState['status'], error: string | null): void {
    if (this.ports.scopeRetired()) {
      status = 'unavailable';
      error = 'SEARCH_SCOPE_INVALID';
    }
    if (status !== 'ready') this.ports.retireGraph();
    this.projected = projectEngineState({
      status,
      error,
      maintenanceWarning: this.reconciliation.maintenanceWarning,
      generation: this.reconciliation.generation,
      busy: this.pendingRun !== null,
      scopeRetired: this.ports.scopeRetired(),
      attachmentAdmissionDeferred: this.reconciliation.attachmentAdmissionDeferred,
      unavailableAttachments: this.ports.attachments
        ? this.reconciliation.unavailableAttachments
        : undefined,
    });
  }
  /** Reuse the source owner's immutable predicate, including for recovered data. */
  private generationAllowed(generation: IndexGeneration | SegmentedGeneration): boolean {
    const scope = this.ports.hardScope;
    this.ports.requireScope();
    if (!this.ports.attachments && !markdownGeneration(generation)) return false;
    const allowed =
      !scope ||
      (!scope.hasExclusions && !('current' in scope)) ||
      generation.documents.every((doc) => scope.allows(doc.sourceId));
    this.ports.requireScope();
    return allowed;
  }
  async start(): Promise<void> {
    const live = this.ports.scopeCurrent();
    if (this.sealed || this.initialized) throw new StandaloneError('LIFECYCLE_INVALID');
    if (!live) throw new StandaloneError('SEARCH_SCOPE_INVALID');
    this.initialized = true;
    this.recordState('initializing', null);
    try {
      if (this.ports.attachments)
        this.segmented = await SegmentedGenerationStore.open(
          this.ports.store.dir,
          this.ports.provider.rootId,
        );
      const result = this.segmented ? await this.segmented.load() : await this.ports.store.load();
      this.ports.requireScope();
      if (this.sealed) return;
      if (
        !admitLoadedGeneration(
          result,
          this.reconciliation,
          (generation) => this.generationAllowed(generation),
          (status, error) => this.recordState(status, error),
        )
      )
        return;
      this.ports.requestReconcile();
    } catch (error) {
      this.ports.requireScope();
      this.recordState('failed', standaloneErrorCode(error));
      throw error;
    }
  }
  // Event mutation immediately invalidates a pending publication. Search rehashes
  // the current source whether or not an Obsidian event has arrived.
  changed(path?: string): void {
    if (!this.ports.scopeCurrent() || this.sealed) return;
    this.reconciliation.invalidateForSourceChange();
    this.reconciliation.abortAttachmentRun();
    this.ports.retireGraph();
    this.enqueueChange(path);
    this.schedule();
  }
  // Full reconciliation dominates the bounded exact-path set.
  private enqueueChange(path?: string): void {
    this.reconciliation.enqueue(
      path,
      (value) => (this.ports.attachments ? validDocumentPath(value) : validPath(value)),
      BOUNDS.practicalSources,
    );
  }
  // Returns false if publication has crossed the irreversible CURRENT-rename
  // boundary: pause later jobs, but never claim that committed work was canceled.
  cancel(): boolean {
    this.ports.scopeCurrent();
    this.suspended = true;
    this.reconciliation.abortAttachmentRun();
    this.ports.retireGraph();
    if (!this.reconciliation.cancelOrDefer()) {
      this.recordState(
        this.reconciliation.generation ? 'degraded' : 'unavailable',
        'CANCEL_DEFERRED',
      );
      return false;
    }
    this.recordState(this.reconciliation.generation ? 'degraded' : 'unavailable', 'CANCELLED');
    return true;
  }
  resume(): void {
    this.ports.scopeCurrent();
    if (this.sealed) throw new StandaloneError('LIFECYCLE_INVALID');
    this.suspended = false;
    this.ports.requestReconcile();
  }
  private schedule(): void {
    if (
      !this.ports.scopeCurrent() ||
      !this.initialized ||
      this.sealed ||
      this.suspended ||
      this.pendingRun ||
      this.localReads.busy()
    )
      return;
    // Publish the reservation before run() can enter any source callback.
    this.pendingRun = Promise.resolve()
      .then(() => {
        if (!this.ports.scopeCurrent() || this.sealed || this.suspended) return;
        return this.run();
      })
      .catch((error) => {
        if (this.ports.scopeCurrent())
          this.recordState(
            this.reconciliation.generation ? 'degraded' : 'failed',
            standaloneErrorCode(error),
          );
      })
      .finally(() => {
        const live = this.ports.scopeCurrent();
        this.pendingRun = null;
        this.projected.busy = false;
        if (live && !this.sealed && !this.suspended && this.reconciliation.hasPendingWork)
          this.schedule();
      });
    this.projected.busy = true;
  }
  async whenIdle(): Promise<void> {
    for (;;) {
      // Observe effectful authority and admit eligible queued work before
      // the idle decision. Neither a finally callback nor a scheduler may
      // run between the last inspection of reservations and returning idle.
      this.ports.scopeCurrent();
      this.schedulePendingLocalWork();
      const { physical, logical } = this.localReads.state();
      const pending = this.pendingRun ?? physical ?? logical;
      if (!pending) return;
      await pending.catch(() => {});
    }
  }

  /** Callback-free admission predicate shared by parser-backed routes.
   * Observe all effectful inputs before the final test and reserve without
   * invoking a port between that test and the promise assignments. */
  localAdmissionBusy(): boolean {
    return (
      this.sealed ||
      !this.initialized ||
      this.suspended ||
      !!this.pendingRun ||
      this.localReads.busy()
    );
  }

  scheduleAfterPhysicalRelease(): void {
    if (!this.sealed && !this.suspended && this.reconciliation.hasPendingWork) this.schedule();
  }
  schedulePendingLocalWork(): void {
    if (
      this.ports.scopeCurrent() &&
      !this.sealed &&
      !this.suspended &&
      this.reconciliation.hasPendingWork
    )
      this.schedule();
  }

  private reconciliationRetired(revision: number): boolean {
    return this.sealed || this.suspended || revision !== this.reconciliation.currentRevision;
  }
  private run(): Promise<void> {
    return executeReconciliation(
      {
        provider: this.ports.provider,
        parser: this.ports.parser,
        attachments: this.ports.attachments,
        store: this.ports.store,
        segmentedStore: () => this.segmented,
        hardScope: this.ports.hardScope,
        scopeCurrent: () => this.ports.scopeCurrent(),
        requireScope: () => this.ports.requireScope(),
        retired: (revision) => this.reconciliationRetired(revision),
        stopped: () => this.sealed,
        paused: () => this.suspended,
        pauseForUncertainPublication: () => {
          this.suspended = true;
        },
        recordState: (status, error) => this.recordState(status, error),
        generationAllowed: (generation) => this.generationAllowed(generation),
        yieldJob: () => this.ports.yieldJob(),
        now: () => this.ports.now(),
      },
      this.reconciliation,
    );
  }

  async close(): Promise<void> {
    this.ports.scopeCurrent();
    this.sealed = true;
    this.reconciliation.abortAttachmentRun();
    this.ports.retireGraph();
    this.reconciliation.cancel();
    try {
      if (this.ports.attachments) {
        const results = await Promise.allSettled([
          this.ports.parser.close(),
          this.ports.attachments.close(),
        ]);
        if (this.pendingRun) await this.pendingRun;
        const failure = results.find((result) => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      } else await this.ports.parser.close(); // Interrupt CPU-bound parse immediately on unload.
      this.ports.scopeCurrent();
      if (this.pendingRun) await this.pendingRun;
      this.ports.scopeCurrent();
      const physical = this.localReads.state().physical;
      if (physical) await physical.catch(() => {});
      const logical = this.localReads.state().logical;
      if (logical) await logical.catch(() => {});
      this.ports.scopeCurrent();
      this.recordState('unavailable', 'LIFECYCLE_INVALID');
    } finally {
      this.ports.scopeCurrent();
    }
  }
}
