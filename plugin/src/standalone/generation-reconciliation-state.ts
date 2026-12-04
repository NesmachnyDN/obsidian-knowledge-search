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
 * obligations.  It deliberately knows nothing about parsing, source scope or
 * persistence: the engine supplies those authorities and the store remains the
 * sole CURRENT publisher.
 */
export class GenerationReconciliationState {
  generation: ActiveGeneration | null = null;
  recoveryNeedsPublication = false;
  unavailableAttachments = new Set<string>();
  versionHints: string[] | null = null;
  verifiedAt = 0;
  publishing = false;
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
