import type { CallContext } from '../ai/contracts';

/**
 * One scoped operation owns its lifecycle. The controller still owns the
 * shared retirement cut and the retained generation payload.
 */
export class ScopedOperationLifecycle<Result, Retained> {
  #retired = false;
  #inFlight = true;
  #physicalReads = 0;
  #timer?: ReturnType<typeof setTimeout>;
  readonly abort: AbortController;
  readonly context: CallContext;
  readonly revision: number;
  readonly sourceRevision: number;
  readonly retained?: Retained;
  #resolve: (result: Result) => void;

  constructor(options: {
    abort: AbortController;
    context: CallContext;
    revision: number;
    sourceRevision: number;
    retained?: Retained;
    resolve: (result: Result) => void;
  }) {
    this.abort = options.abort;
    this.context = options.context;
    this.revision = options.revision;
    this.sourceRevision = options.sourceRevision;
    this.retained = options.retained;
    this.#resolve = options.resolve;
    Object.freeze(this);
  }

  get inFlight(): boolean {
    return this.#inFlight;
  }

  get retired(): boolean {
    return this.#retired;
  }

  get physicalReads(): number {
    return this.#physicalReads;
  }

  startWork(): void {
    this.#inFlight = true;
  }

  finishWork(): void {
    this.#inFlight = false;
  }

  beginPhysicalRead(): () => void {
    this.#physicalReads++;
    let pending = true;
    return () => {
      if (!pending) return;
      pending = false;
      this.#physicalReads--;
    };
  }

  setTimeout(callback: () => void, duration: number): void {
    this.#timer = setTimeout(callback, duration);
  }

  clearTimeout(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  seal(): boolean {
    if (this.#retired) return false;
    this.#retired = true;
    this.clearTimeout();
    return true;
  }

  finish(result: Result): void {
    this.#resolve(result);
  }
}

/** Holds the same scoped reservation until its exact owner releases it. */
export class ScopedRetrievalSlot<
  Turn extends {
    readonly retired: boolean;
    readonly inFlight: boolean;
    readonly physicalReads: number;
  },
> {
  #current?: Turn;

  get current(): Turn | undefined {
    return this.#current;
  }

  reserve(turn: Turn): void {
    this.#current = turn;
  }

  release(turn: Turn): void {
    if (this.#current === turn) this.#current = undefined;
  }

  releaseRetired(retirementRunning: boolean): void {
    const turn = this.#current;
    if (turn?.retired && !turn.inFlight && !turn.physicalReads && !retirementRunning)
      this.release(turn);
  }
}
