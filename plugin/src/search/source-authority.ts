/** Host-internal source constituent only. No listener, operation grant, or
 * provider authority. The frozen seal reads a private, irreversible local bit. */
export type SourceRevisionSeal = Readonly<{
  revision: number;
  retired: boolean;
}>;

type SourceScope = {
  sourceScopeCurrent?(): boolean;
  sourceScopeSealCurrent?(): boolean;
};

/** Narrow controller callbacks retain the shared retirement transaction owner. */
export type SourceAuthorityPort = Readonly<{
  engine(): SourceScope | undefined;
  disposed(): boolean;
  externalRetirementPending(): boolean;
  sourceRetirementRunning(): boolean;
  authorityCurrent(): boolean;
  captureAllowed(): boolean;
  invalidate(): void;
  markOverflow(): void;
  retireSealEffects(): void;
  emit(): void;
  failRetirement(): void;
}>;

/** Controller-local identity, logical seal and physical-source-drain authority. */
export class SourceAuthority {
  private revision = 0;
  private seal?: { seal: SourceRevisionSeal; state: { retired: boolean } };
  private readonly drains = new Set<Promise<void>>();
  private drainFailed = false;

  constructor(
    private readonly port: SourceAuthorityPort,
    private readonly maxDrains: number,
  ) {}

  get currentRevision(): number {
    return this.revision;
  }
  get hasActiveDrains(): boolean {
    return this.drains.size > 0;
  }
  get hasDrainFailure(): boolean {
    return this.drainFailed;
  }
  get retirementPending(): boolean {
    return this.port.externalRetirementPending() || this.hasActiveDrains || this.drainFailed;
  }
  scopeCurrent(): boolean {
    const engine = this.port.engine();
    return (engine?.sourceScopeCurrent?.() ?? true) && this.port.engine() === engine;
  }
  identityCurrent(revision: number): boolean {
    return (
      this.scopeCurrent() &&
      !this.port.disposed() &&
      revision === this.revision &&
      !this.retirementPending
    );
  }
  authorityCurrent(revision: number): boolean {
    return this.identityCurrent(revision) && this.port.authorityCurrent();
  }
  capture(): SourceRevisionSeal | null {
    const revision = this.revision;
    if (!this.authorityCurrent(revision) || !this.port.captureAllowed()) return null;
    if (!this.seal) {
      const state = { retired: false },
        engine = this.port.engine();
      // The exact native owner's passive signal is already sealed when
      // its synchronous abort observers run, before host retirement callbacks.
      const seal = Object.freeze({
        revision,
        get retired() {
          return state.retired || engine?.sourceScopeSealCurrent?.() === false;
        },
      });
      this.seal = { seal, state };
    }
    return this.seal.seal;
  }
  advance(): number {
    this.retireSeal();
    return ++this.revision;
  }
  retireSeal(): void {
    if (this.seal) this.seal.state.retired = true;
    this.seal = undefined;
    this.port.retireSealEffects();
  }
  markOverflow(): void {
    if (!this.port.disposed() && !this.retirementPending) this.advance();
    this.port.markOverflow();
  }
  trackDrain(work: Promise<void>): void {
    if (this.port.disposed()) {
      void work.catch(() => {});
      return;
    }
    if (this.drains.size >= this.maxDrains) {
      this.markOverflow();
      void work.catch(() => {});
      return;
    }
    const inWave = this.port.sourceRetirementRunning();
    // A first source drain inside an ordinary evidence-abort wave still
    // loses source currency. Do not let the old revision revive after drain.
    const firstSourceInWave = inWave && !this.retirementPending;
    this.drains.add(work);
    // A standalone drain or the first source drain inside an ordinary
    // retirement wave must also retire the shared publication rights.
    if (!inWave || firstSourceInWave) this.port.invalidate();
    void work.then(
      () => {
        this.drains.delete(work);
        if (!this.port.disposed()) this.port.emit();
      },
      () => {
        this.drains.delete(work);
        this.drainFailed = true;
        if (!this.port.disposed()) {
          this.port.failRetirement();
          this.port.emit();
        }
      },
    );
  }
  settleCurrentDrains(): Promise<PromiseSettledResult<void>[]> {
    // Snapshot membership before promise assimilation can observe additional work.
    const currentDrains = Array.from(this.drains);
    return Promise.allSettled(currentDrains);
  }
}
