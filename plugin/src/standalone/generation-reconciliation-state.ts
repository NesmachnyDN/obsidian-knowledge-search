import type { IndexGeneration } from './contracts';
import type { SegmentedGeneration } from './segmented-generation';

export type ActiveGeneration = IndexGeneration | SegmentedGeneration;

export type ReconciliationWork = Readonly<{
  revision: number;
  full: boolean;
  changes: ReadonlySet<string>;
}>;

/**
 * The one mutable owner for a Standalone generation and its reconciliation
 * obligations, including the exact attachment cancellation handle and
 * publication maintenance outcome. The engine supplies parser/source authority;
 * the store remains the sole CURRENT publisher.
 */
export class GenerationReconciliationState {
  generation: ActiveGeneration | null = null;
  recoveryNeedsPublication = false;
  unavailableAttachments = new Set<string>();
  // Retained native projections have no current runtime admission.
  attachmentAdmissionDeferred = false;
  versionHints: string[] | null = null;
  verifiedAt = 0;
  publishing = false;
  maintenanceWarning: string | null = null;
  private attachmentRun?: AbortController;
  private pending = new Set<string>();
  private all = false;
  private revision = 0;

  get currentRevision(): number {
    return this.revision;
  }

  get hasPendingWork(): boolean {
    return this.all || this.pending.size > 0;
  }

  load(generation: ActiveGeneration | null, recovered: boolean): void {
    this.generation = generation;
    this.attachmentAdmissionDeferred =
      generation?.documents.some((doc) => doc.sourceType !== 'markdown') ?? false;
    this.recoveryNeedsPublication = recovered;
  }

  clearForScopeRetirement(): void {
    this.generation = null;
    this.versionHints = null;
    this.pending.clear();
    this.all = false;
  }

  invalidateForSourceChange(): void {
    this.revision++;
  }

  enqueue(path: string | undefined, acceptsPath: (value: string) => boolean, limit: number): void {
    if (this.all) return;
    if (path && acceptsPath(path)) {
      this.pending.add(path);
      if (this.pending.size <= limit) return;
    }
    this.pending.clear();
    this.all = true;
  }

  cancel(): number {
    this.revision++;
    this.pending.clear();
    this.all = false;
    return this.revision;
  }

  cancelOrDefer(): boolean {
    this.pending.clear();
    this.all = false;
    if (this.publishing) return false;
    this.revision++;
    return true;
  }

  takeWork(): ReconciliationWork {
    const work: ReconciliationWork = Object.freeze({
      revision: this.revision,
      full: this.all || !this.generation,
      changes: new Set(this.pending),
    });
    this.all = false;
    this.pending.clear();
    return work;
  }

  requeueRetired(
    work: ReconciliationWork,
    acceptsPath: (value: string) => boolean,
    limit: number,
  ): void {
    if (work.full) {
      this.enqueue(undefined, acceptsPath, limit);
      return;
    }
    for (const path of work.changes) {
      this.enqueue(path, acceptsPath, limit);
      if (this.all) break;
    }
  }

  isCurrent(generation: ActiveGeneration | null, revision: number): boolean {
    return this.generation === generation && this.revision === revision;
  }

  capture(): Readonly<{
    generation: ActiveGeneration | null;
    revision: number;
  }> {
    return Object.freeze({
      generation: this.generation,
      revision: this.revision,
    });
  }

  beginAttachmentRun(enabled: boolean): AbortController | undefined {
    const run = enabled ? new AbortController() : undefined;
    this.attachmentRun = run;
    return run;
  }

  abortAttachmentRun(): void {
    this.attachmentRun?.abort();
  }

  finishAttachmentRun(run: AbortController | undefined): void {
    if (this.attachmentRun === run) this.attachmentRun = undefined;
  }

  beginPublication(): void {
    this.publishing = true;
  }

  finishPublication(): void {
    this.publishing = false;
  }

  retainOutcome(generation: ActiveGeneration, unavailable: Set<string>): void {
    this.generation = generation;
    this.unavailableAttachments = unavailable;
  }

  publish(generation: ActiveGeneration, unavailable: Set<string>): void {
    this.retainOutcome(generation, unavailable);
    this.recoveryNeedsPublication = false;
  }

  publicationUncertain(): void {
    this.generation = null;
    this.versionHints = null;
  }
}
