import type { LocalGraphLease, LocalGraphResult } from '../standalone/graph-retrieval';
import { freezeScope } from '../standalone/chat-scope';
import type { ApiResult } from './controller-result';

declare const graphOperation: unique symbol;

/** Opaque exact identity for one Graph presentation operation. */
export type GraphOperation = { readonly [graphOperation]: true };

type GraphOperationState<Engine> = {
  readonly presentationOwner?: object;
  readonly abort: AbortController;
  readonly engine: Engine;
  lease?: LocalGraphLease;
  revision: number;
  sourceRevision: number;
  retired: boolean;
  inFlight: boolean;
  result?: LocalGraphResult;
  finish: (value: ApiResult<LocalGraphResult>) => void;
};

/** Owns graph-only presentation identity, result, lease, and cancellation slot. */
export class GraphOperationOwner<Engine> {
  private operation?: GraphOperation;
  private state?: GraphOperationState<Engine>;

  begin(
    presentationOwner: object | undefined,
    engine: Engine,
    revision: number,
    sourceRevision: number,
    finish: (value: ApiResult<LocalGraphResult>) => void,
  ): GraphOperation {
    const operation = Object.freeze({}) as GraphOperation;
    this.operation = operation;
    this.state = {
      presentationOwner,
      abort: new AbortController(),
      engine,
      revision,
      sourceRevision,
      retired: false,
      inFlight: true,
      finish,
    };
    return operation;
  }

  current(): GraphOperation | undefined {
    return this.operation;
  }

  addCurrentAbortOwner(owners: Set<AbortController>): void {
    if (this.operation && this.state) owners.add(this.state.abort);
  }

  matchesPresentationOwner(operation: GraphOperation, owner: object): boolean {
    return this.operation === operation && this.state?.presentationOwner === owner;
  }

  isCurrent(operation: GraphOperation): boolean {
    return this.operation === operation;
  }

  isLive(operation: GraphOperation): boolean {
    return (
      this.operation === operation &&
      !!this.state &&
      !this.state.retired &&
      !this.state.abort.signal.aborted
    );
  }

  matchesContext(
    operation: GraphOperation,
    revision: number,
    sourceRevision: number,
    engine: Engine,
  ): boolean {
    const state = this.state;
    return (
      this.operation === operation &&
      !!state &&
      state.revision === revision &&
      state.sourceRevision === sourceRevision &&
      state.engine === engine
    );
  }

  captureLease(
    operation: GraphOperation,
    capture: (engine: Engine, signal: AbortSignal) => LocalGraphLease,
  ): boolean {
    const state = this.state;
    if (this.operation !== operation || !state) return false;
    state.lease = capture(state.engine, state.abort.signal);
    return true;
  }

  read(operation: GraphOperation): Promise<LocalGraphResult> {
    const lease = this.stateFor(operation)?.lease;
    if (!lease) throw new Error('Graph operation has no lease');
    return lease.read();
  }

  verify(operation: GraphOperation): Promise<void> {
    const lease = this.stateFor(operation)?.lease;
    if (!lease) throw new Error('Graph operation has no lease');
    return lease.verify();
  }

  leaseCurrent(operation: GraphOperation): boolean {
    return this.stateFor(operation)?.lease?.current() ?? true;
  }

  admitResult(operation: GraphOperation, result: LocalGraphResult): LocalGraphResult | undefined {
    const state = this.stateFor(operation);
    if (!state) return undefined;
    const snapshot = freezeScope(structuredClone(result));
    state.result = snapshot;
    return snapshot;
  }

  result(operation: GraphOperation): LocalGraphResult | undefined {
    return this.stateFor(operation)?.result;
  }

  snapshot(current: (operation: GraphOperation) => boolean): LocalGraphResult | null {
    const operation = this.operation;
    const result = operation ? this.result(operation) : undefined;
    return result && current(operation!) ? result : null;
  }

  isInFlight(operation: GraphOperation): boolean {
    return this.stateFor(operation)?.inFlight ?? false;
  }

  currentInFlight(): boolean {
    return !!this.operation && this.isInFlight(this.operation);
  }

  enterNavigation(operation: GraphOperation): void {
    const state = this.stateFor(operation);
    if (state && !state.inFlight) state.inFlight = true;
  }

  exitInFlight(operation: GraphOperation): void {
    const state = this.stateFor(operation);
    if (state) state.inFlight = false;
  }

  settle(operation: GraphOperation, value: ApiResult<LocalGraphResult>): void {
    const state = this.stateFor(operation);
    if (state) state.finish(value);
  }

  retire(
    operation: GraphOperation | undefined,
    code: string,
    transfer: (owner: AbortController, revision: number) => void,
  ): void {
    if (!operation || this.operation !== operation || !this.state || this.state.retired) return;
    const state = this.state;
    state.retired = true;
    this.operation = undefined;
    this.state = undefined;
    state.result = undefined;
    state.lease = undefined;
    state.finish({ apiVersion: 1, ok: false, error: code });
    transfer(state.abort, state.revision);
  }

  private stateFor(operation: GraphOperation): GraphOperationState<Engine> | undefined {
    return this.operation === operation ? this.state : undefined;
  }
}
