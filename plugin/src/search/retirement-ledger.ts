/** A concrete abort remains pinned until its own callback settles. Source
 * callbacks share the same bounded ledger but never consume owner capacity. */
export type RetirementPin<Role extends string = string> = {
  kind: 'source' | 'evidence' | 'role';
  revision: number;
  owner?: AbortController;
  role?: Role;
  running?: boolean;
  run: () => void;
  attempted: boolean;
  failed?: boolean;
};

/** Read-only diagnostic state. A pin callback is ledger-owned and is never inspectable. */
export type RetirementPinInspection<Role extends string = string> = Readonly<
  Omit<RetirementPin<Role>, 'run'>
>;

type LedgerPin<Role extends string> = RetirementPin<Role> & {
  inspection: RetirementPinInspection<Role>;
};

type RetirementWavePort<Role extends string> = Readonly<{
  sourceBudget: number;
  concreteOwnerLimit: number;
  concreteOwnerCount(): number;
  disposed(): boolean;
  terminalRetired(): boolean;
  reportFailure(pin: RetirementPinInspection<Role>): void;
  notifyRole(): void;
  settled(): void;
}>;

// A failed detached Graph/scoped pin retains physical ownership, but does not
// itself invalidate the current immutable Basic read.
function independentBasicPin(item: RetirementPinInspection): boolean {
  return (
    item.kind === 'evidence' &&
    !item.role &&
    !!item.owner &&
    item.attempted &&
    !!item.failed &&
    !item.running
  );
}

/**
 * Controller-local transaction ledger for retirement pins. It owns mutation of
 * pin membership, attempts, terminal retry preparation and the two drain-wave
 * markers. Publication and source authority remain separate transactions.
 */
export class RetirementPinLedger<Role extends string = string> {
  private readonly pins: LedgerPin<Role>[] = [];
  private _running = false;
  private _sourceRunning = false;
  private _overflow = false;
  private _sharedHookFault = false;

  /** Stable, read-only inspection only; production callers use predicates. */
  get obligations(): readonly RetirementPinInspection<Role>[] {
    return Object.freeze(this.pins.map((pin) => pin.inspection));
  }
  get running(): boolean {
    return this._running;
  }
  get sourceRunning(): boolean {
    return this._sourceRunning;
  }
  get overflow(): boolean {
    return this._overflow;
  }
  get sharedHookFault(): boolean {
    return this._sharedHookFault;
  }

  markOverflow(): void {
    this._overflow = true;
  }
  clearSharedHookFault(): void {
    this._sharedHookFault = false;
  }
  latchSharedHookFault(): void {
    this._sharedHookFault = true;
  }
  startDrain(): boolean {
    if (this._running) return false;
    this._running = true;
    return true;
  }
  finishDrain(sourceRunningAtEntry: boolean): void {
    this._running = false;
    this._sourceRunning = sourceRunningAtEntry;
  }
  startSourceDrain(): boolean {
    if (this._sourceRunning) return false;
    this._sourceRunning = true;
    return true;
  }
  finishSourceDrain(): void {
    this._sourceRunning = false;
  }
  sourceCapacityReached(maxSourcePins: number): boolean {
    return (
      this.pins.length >= maxSourcePins &&
      this.pins.filter((item) => item.kind === 'source').length >= maxSourcePins
    );
  }
  acceptsOwner(owner: AbortController | undefined): boolean {
    return !owner || (!this.pins.some((item) => item.owner === owner) && !owner.signal.aborted);
  }
  enqueue(pin: RetirementPin<Role>): boolean {
    if (!this.acceptsOwner(pin.owner)) return false;
    const owned = { ...pin } as LedgerPin<Role>;
    const inspection = Object.freeze(
      Object.defineProperties(
        {},
        {
          kind: { enumerable: true, get: () => owned.kind },
          revision: { enumerable: true, get: () => owned.revision },
          owner: { enumerable: true, get: () => owned.owner },
          role: { enumerable: true, get: () => owned.role },
          running: { enumerable: true, get: () => owned.running },
          attempted: { enumerable: true, get: () => owned.attempted },
          failed: { enumerable: true, get: () => owned.failed },
        },
      ),
    ) as RetirementPinInspection<Role>;
    owned.inspection = inspection;
    this.pins.push(owned);
    return true;
  }
  some(predicate: (pin: RetirementPinInspection<Role>) => boolean): boolean {
    return this.pins.some((pin) => predicate(pin.inspection));
  }
  pending(forBasic = false): boolean {
    return this.some(
      (item) =>
        item.kind !== 'source' &&
        !item.role &&
        (item.failed || !this.running) &&
        (!forBasic || !independentBasicPin(item)),
    );
  }

  get sharedOptionalPending(): boolean {
    return this.some((item) => item.kind === 'evidence' && !!item.role && !!item.failed);
  }

  get blockingBasicPins(): boolean {
    return this.some((item) => !item.role && !independentBasicPin(item));
  }

  find(
    predicate: (pin: RetirementPinInspection<Role>) => boolean,
  ): RetirementPinInspection<Role> | undefined {
    return this.pins.find((pin) => predicate(pin.inspection))?.inspection;
  }
  private next(
    maxSourceAttempts: number,
    sourceAttempts: number,
    concreteAttempts: number,
    concreteBudget: number,
  ): LedgerPin<Role> | undefined {
    return this.pins.find(
      (item) =>
        !item.attempted &&
        !item.running &&
        (item.kind === 'source'
          ? sourceAttempts < maxSourceAttempts
          : concreteAttempts < concreteBudget),
    );
  }
  #execute(pin: LedgerPin<Role>): boolean {
    pin.attempted = true;
    pin.running = true;
    try {
      pin.run();
      const index = this.pins.indexOf(pin);
      if (index >= 0) this.pins.splice(index, 1);
      return true;
    } catch {
      pin.failed = true;
      return false;
    } finally {
      pin.running = false;
    }
  }
  executeNext(
    maxSourceAttempts: number,
    sourceAttempts: number,
    concreteAttempts: number,
    concreteBudget: number,
    prepare: (pin: RetirementPinInspection<Role>) => boolean,
  ): { pin: RetirementPinInspection<Role>; succeeded?: boolean } | undefined {
    const pin = this.next(maxSourceAttempts, sourceAttempts, concreteAttempts, concreteBudget);
    if (!pin) return undefined;
    pin.attempted = true;
    if (!prepare(pin.inspection)) return { pin: pin.inspection };
    return { pin: pin.inspection, succeeded: this.#execute(pin) };
  }
  /** The existing ledger owns the bounded synchronous wave and its markers.
   * Reentrant calls join the active wave; publication occurs only after its cut. */
  drainWave(host: RetirementWavePort<Role>): void {
    if (!this.startDrain()) return;
    const sourceRunningAtEntry = this.sourceRunning;
    try {
      this.executeWave(host);
    } finally {
      this.finishDrain(sourceRunningAtEntry);
      host.settled();
    }
  }

  private executeWave(host: RetirementWavePort<Role>): void {
    let sourceAttempts = 0,
      concreteAttempts = 0;
    // The closed entry owner set allows one initial attempt and one terminal retry.
    const concreteBudget = 2 * Math.max(host.concreteOwnerLimit, host.concreteOwnerCount());
    for (let count = 0; count < host.sourceBudget + concreteBudget; count++) {
      if (host.disposed() && !host.terminalRetired()) break;
      const next = this.executeNext(
        host.sourceBudget,
        sourceAttempts,
        concreteAttempts,
        concreteBudget,
        (obligation) => {
          if (obligation.kind === 'source') {
            sourceAttempts++;
            return !host.disposed();
          }
          concreteAttempts++;
          return true;
        },
      );
      if (!next) break;
      if (next.succeeded === false) host.reportFailure(next.pin);
      if (next.pin.kind === 'role' && !host.disposed()) host.notifyRole();
    }
  }

  executeRole(role: Role): { pin: RetirementPinInspection<Role>; succeeded: boolean } | undefined {
    const pin = this.pins.find((item) => item.role === role);
    if (!pin) return undefined;
    return { pin: pin.inspection, succeeded: this.#execute(pin) };
  }
  retryNonRunningNonRole(): void {
    for (const pin of this.pins) if (!pin.running && pin.kind !== 'role') pin.attempted = false;
  }
  prepareTerminal(): void {
    for (let index = this.pins.length - 1; index >= 0; index--)
      if (this.pins[index]!.kind === 'source') this.pins.splice(index, 1);
    for (const pin of this.pins) if (!pin.running) pin.attempted = false;
  }
  ownerPins(): readonly AbortController[] {
    return this.pins.flatMap((pin) => (pin.owner ? [pin.owner] : []));
  }
}
