import assert from 'node:assert/strict';

type GraphOwnerProbe = {
  readonly graph: {
    addCurrentAbortOwner(owners: Set<AbortController>): void;
    currentInFlight(): boolean;
  };
};

type ScopedOwnerProbe = {
  readonly scopedRetrieval?: {
    readonly abort: AbortController;
    readonly inFlight: boolean;
  };
};

type GraphOrScopedController<GraphRequest, Scope, ScopedRequest, GraphResult, ScopedResult> = {
  graphSearch(request: GraphRequest): Promise<GraphResult>;
  startScopedChatRetrieval(
    scope: Scope,
    request: ScopedRequest,
  ): { readonly result: Promise<ScopedResult>; cancel(): void };
};

/** Test-only access to the exact opaque Graph operation owner. */
export function graphAbortOwner(controller: unknown): AbortController {
  const owners = new Set<AbortController>();
  (controller as GraphOwnerProbe).graph.addCurrentAbortOwner(owners);
  assert.equal(owners.size, 1, 'Graph operation must retain one exact abort owner');
  return owners.values().next().value!;
}

export function graphCurrentInFlight(controller: unknown): boolean {
  return (controller as GraphOwnerProbe).graph.currentInFlight();
}

export function graphOrScopedAbortOwner(controller: unknown, graph: boolean): AbortController {
  if (graph) return graphAbortOwner(controller);
  const owner = (controller as ScopedOwnerProbe).scopedRetrieval?.abort;
  assert.ok(owner, 'Scoped operation must retain an exact abort owner');
  return owner;
}

/** Returns the exact opaque owner and its real bound abort for fault probes. */
export function graphOrScopedAbortProbe(
  controller: unknown,
  graph: boolean,
): {
  readonly owner: AbortController;
  readonly abort: () => void;
} {
  const owner = graphOrScopedAbortOwner(controller, graph);
  return { owner, abort: owner.abort.bind(owner) };
}

/** Starts the operation before exposing the exact owner used by its fault probe. */
export function startGraphOrScopedOwnerProbe<
  GraphRequest,
  Scope,
  ScopedRequest,
  GraphResult,
  ScopedResult,
>(
  controller: GraphOrScopedController<
    GraphRequest,
    Scope,
    ScopedRequest,
    GraphResult,
    ScopedResult
  >,
  graph: boolean,
  graphRequest: GraphRequest,
  scope: Scope,
  scopedRequest: ScopedRequest,
): {
  readonly result: Promise<GraphResult | ScopedResult>;
  readonly cancel?: () => void;
  readonly owner: AbortController;
  readonly abort: () => void;
} {
  if (graph) {
    const result = controller.graphSearch(graphRequest);
    return { result, ...graphOrScopedAbortProbe(controller, true) };
  }
  const turn = controller.startScopedChatRetrieval(scope, scopedRequest);
  return {
    result: turn.result,
    cancel: () => turn.cancel(),
    ...graphOrScopedAbortProbe(controller, false),
  };
}

export function graphOrScopedInFlight(controller: unknown, graph: boolean): boolean {
  if (graph) return graphCurrentInFlight(controller);
  return (controller as ScopedOwnerProbe).scopedRetrieval?.inFlight ?? false;
}
