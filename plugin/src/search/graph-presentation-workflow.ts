import { StandaloneError, type EvidenceHit } from '../standalone/contracts';
import { parseGraphQuery } from '../standalone/graph-expansion';
import type { LocalGraphResult } from '../standalone/graph-retrieval';
import type { Engine } from './retained-chat-contracts';
import type { GraphOperationOwner, GraphOperation } from './graph-operation-owner';
import { executeGraphSearch, openGraphEvidence } from './graph-presentation-execution';
import { failure, type ApiResult } from './controller-result';
import type { NavigationAuthority } from './navigation';
import type { UiState } from './status';

export type GraphAdmission = { engine: Engine } | { code: string };
type GraphPresentationPort = Readonly<{
  admit(): GraphAdmission;
  reset(state: UiState, reserve: (revision: number) => void): number;
  ownsRevision(revision: number): boolean;
  revision(): number;
  sourceRevision(): number;
  engine(): Engine | undefined;
  disposed(): boolean;
  authorityAvailable(): boolean;
  sharedTransition(): boolean;
  emit(): void;
  invalidate(): void;
  drain(): void;
  reservePublication(): void;
  navigate(hit: EvidenceHit, authority: NavigationAuthority): Promise<void>;
  enqueueAbort(owner: AbortController, revision: number): void;
}>;

/** Graph-only request and presentation coordination over the existing exact
 * owner. Shared reset, source admission and retirement remain host-owned. */
export class GraphPresentationWorkflow {
  constructor(
    private readonly graph: GraphOperationOwner<Engine>,
    private readonly host: GraphPresentationPort,
  ) {}
  /** Explicit local graph retrieval. The result is held only as the current
   * presentation authority and is deliberately excluded from lexical state. */
  graphSearch(input: unknown, presentationOwner?: object): Promise<ApiResult<LocalGraphResult>> {
    let request: ReturnType<typeof parseGraphQuery>;
    try {
      request = parseGraphQuery(input);
    } catch (error) {
      return Promise.resolve(
        failure(error instanceof StandaloneError ? error.code : 'GRAPH_REQUEST_INVALID'),
      );
    }
    const admission = this.host.admit();
    if ('code' in admission) return Promise.resolve(failure(admission.code));
    const engine = admission.engine;
    let finish!: (value: ApiResult<LocalGraphResult>) => void;
    const result = new Promise<ApiResult<LocalGraphResult>>((resolve) => {
      finish = resolve;
    });
    let operation!: GraphOperation;
    const revision = this.host.reset(
      {
        phase: 'idle',
        message: 'Results cleared; search to verify current sources.',
        response: null,
      },
      (owned) => {
        operation = this.graph.begin(
          presentationOwner,
          engine,
          owned,
          this.host.sourceRevision(),
          finish,
        );
      },
    );
    if (this.host.ownsRevision(revision)) this.host.emit();
    void executeGraphSearch(this.graph, operation, request, {
      current: (operation) => this.graphCurrent(operation),
      sharedTransition: () => this.host.sharedTransition(),
      emit: () => this.host.emit(),
      revoke: (operation, code) => this.revokeGraphOperation(operation, code),
      drain: () => this.host.drain(),
    });
    return result;
  }
  /** A closing panel may retire only its own graph operation. */
  retireGraphPresentation(owner: object): void {
    const operation = this.graph.current();
    if (operation && this.graph.matchesPresentationOwner(operation, owner)) this.host.invalidate();
  }
  /** Detached immutable current view, not a source/disclosure authority. */
  graphSnapshot(): LocalGraphResult | null {
    return this.graph.snapshot((operation) => this.graphCurrent(operation));
  }
  graphResultCurrent(expected: LocalGraphResult): boolean {
    return this.graphSnapshot() === expected;
  }
  /** Only exact current result identity and bounded indexes select evidence.
   * A cloned/foreign/previous view cannot open a newer result by index. */
  openGraphEvidence(
    expected: LocalGraphResult,
    index: number,
    step?: number,
    anchor?: number,
  ): Promise<ApiResult<null>> {
    return openGraphEvidence(this.graph, expected, index, step, anchor, {
      current: (operation) => this.graphCurrent(operation),
      sharedTransition: () => this.host.sharedTransition(),
      navigate: (hit, authority) => this.host.navigate(hit, authority),
      revoke: (operation, code) => this.revokeGraphOperation(operation, code),
      reservePublication: () => this.host.reservePublication(),
      drain: () => this.host.drain(),
    });
  }
  private graphCurrent(operation: GraphOperation): boolean {
    return (
      !this.host.disposed() &&
      this.graph.isLive(operation) &&
      this.graph.matchesContext(
        operation,
        this.host.revision(),
        this.host.sourceRevision(),
        this.host.engine()!,
      ) &&
      this.host.authorityAvailable() &&
      this.graph.leaseCurrent(operation)
    );
  }
  revokeGraphOperation(operation = this.graph.current(), code = 'SUPERSEDED'): void {
    this.graph.retire(operation, code, this.host.enqueueAbort);
  }
}
