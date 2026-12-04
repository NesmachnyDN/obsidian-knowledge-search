import { StandaloneError, type EvidenceHit } from '../standalone/contracts';
import type { GraphQuery } from '../standalone/graph-expansion';
import type { GraphExcerpt, LocalGraphResult } from '../standalone/graph-retrieval';
import type { NavigationAuthority } from './navigation';
import type { Engine } from './retained-chat-contracts';
import type { GraphOperationOwner, GraphOperation } from './graph-operation-owner';
import { failure, type ApiResult } from './controller-result';

type GraphExecutionPort = Readonly<{
  current(operation: GraphOperation): boolean;
  sharedTransition(): boolean;
  emit(): void;
  revoke(operation: GraphOperation, code: string): void;
  drain(): void;
}>;
export async function executeGraphSearch(
  owner: GraphOperationOwner<Engine>,
  operation: GraphOperation,
  request: GraphQuery,
  host: GraphExecutionPort,
): Promise<void> {
  let value: ApiResult<LocalGraphResult>;
  try {
    if (!host.current(operation) || host.sharedTransition())
      throw new StandaloneError('SUPERSEDED');
    if (
      !owner.captureLease(operation, (exactEngine, signal) =>
        exactEngine.captureLocalGraph!(request, signal),
      )
    )
      throw new StandaloneError('SUPERSEDED');
    if (!host.current(operation)) throw new StandaloneError('SUPERSEDED');
    const graph = await owner.read(operation);
    if (
      !host.current(operation) ||
      graph.requestId !== request.requestId ||
      JSON.stringify(graph.scope.selector) !== JSON.stringify(request.scope)
    )
      throw new StandaloneError('GRAPH_SOURCE_STALE');
    // Exact graph read ends with full-catalog authentication. No async work
    // between that verified completion and graph-only publication.
    const admitted = owner.admitResult(operation, graph);
    if (!admitted) throw new StandaloneError('SUPERSEDED');
    owner.exitInFlight(operation);
    host.emit();
    if (!host.current(operation) || host.sharedTransition())
      throw new StandaloneError('SUPERSEDED');
    value = { apiVersion: 1, ok: true, value: admitted };
  } catch (error) {
    value = failure(
      !owner.isLive(operation)
        ? 'SUPERSEDED'
        : error instanceof StandaloneError
          ? error.code
          : 'INTERNAL_FAILURE',
    );
    if (owner.isCurrent(operation)) {
      host.revoke(operation, value.error);
      host.drain();
    }
  }
  owner.exitInFlight(operation);
  owner.settle(operation, value);
}
type GraphNavigationPort = Pick<
  GraphExecutionPort,
  'current' | 'sharedTransition' | 'revoke' | 'drain'
> &
  Readonly<{
    navigate(hit: EvidenceHit, authority: NavigationAuthority): Promise<void>;
    reservePublication(): void;
  }>;
export async function openGraphEvidence(
  owner: GraphOperationOwner<Engine>,
  expected: LocalGraphResult,
  index: number,
  step: number | undefined,
  anchor: number | undefined,
  host: GraphNavigationPort,
): Promise<ApiResult<null>> {
  const operation = owner.current(),
    result = operation ? owner.result(operation) : undefined;
  if (!result || !graphNavigationAllowed(owner, host, operation, result, expected, index))
    return failure('NAVIGATION_REJECTED');
  const candidate = result.candidates[index];
  if (!candidate) return failure('NAVIGATION_REJECTED');
  let excerpt: GraphExcerpt = candidate;
  if (step !== undefined || anchor !== undefined) {
    if (!Number.isSafeInteger(step) || !Number.isSafeInteger(anchor) || step! < 0 || anchor! < 0)
      return failure('NAVIGATION_REJECTED');
    const item = candidate.path[step!]?.anchorEvidence[anchor!];
    if (!item) return failure('NAVIGATION_REJECTED');
    excerpt = item;
  }
  const authority: NavigationAuthority = {
    current: () => {
      if (!host.current(operation) || host.sharedTransition())
        throw new StandaloneError('NAVIGATION_REJECTED');
    },
    verify: async () => {
      authority.current();
      await owner.verify(operation);
      authority.current();
    },
  };
  owner.enterNavigation(operation);
  try {
    authority.current();
    await host.navigate(graphExcerptHit(excerpt, expected.generationId), authority);
    authority.current();
    return { apiVersion: 1, ok: true, value: null };
  } catch {
    if (owner.isCurrent(operation)) {
      host.revoke(operation, 'NAVIGATION_REJECTED');
      host.reservePublication();
      host.drain();
    }
    return failure('NAVIGATION_REJECTED');
  } finally {
    owner.exitInFlight(operation);
  }
}
function graphNavigationAllowed(
  owner: GraphOperationOwner<Engine>,
  host: GraphNavigationPort,
  operation: GraphOperation | undefined,
  result: LocalGraphResult,
  expected: LocalGraphResult,
  index: number,
): operation is GraphOperation {
  return (
    !!operation &&
    result === expected &&
    host.current(operation) &&
    !host.sharedTransition() &&
    Number.isSafeInteger(index) &&
    index >= 0 &&
    !owner.isInFlight(operation)
  );
}
function graphExcerptHit(excerpt: GraphExcerpt, generationId: string): EvidenceHit {
  return {
    sourceId: excerpt.sourceId,
    sourceSha256: excerpt.sourceSha256,
    originalExcerpt: excerpt.excerpt,
    sourceLocators: [structuredClone(excerpt.locator)],
    rank: 1,
    lexicalRank: 1,
    retrievalMode: 'lexical',
    indexGenerationId: generationId,
    score: 0,
    headings: [],
    wikiLinks: [],
    properties: [],
  };
}
