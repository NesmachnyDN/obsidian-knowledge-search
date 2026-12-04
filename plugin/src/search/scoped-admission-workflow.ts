import { bindActiveDeadline, remainingOperationMs } from '../ai/active-deadline';
import { StandaloneError, type SearchResponse } from '../standalone/contracts';
import type { ScopeSelector, ScopedSearch } from '../standalone/chat-scope';
import { failure, type ApiResult } from './controller-result';
import type {
  ActiveScopedRetrieval,
  Engine,
  RetainedScopedTurn,
  ScopedRetrievalTurn,
} from './retained-chat-contracts';
import { SCOPED_RETRIEVAL_TIMEOUT_MS } from './retained-chat-contracts';
import { ScopedOperationLifecycle } from './scoped-retrieval-owner';
import { executeScopedTurn } from './scoped-turn-execution';

type ScopedAdmissionPort = Readonly<{
  revisions(): { revision: number; sourceRevision: number };
  current(operation: ActiveScopedRetrieval): boolean;
  reserve(operation: ActiveScopedRetrieval): void;
  configurationBinding(): string;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  release(operation: ActiveScopedRetrieval): void;
  bindRetained: Parameters<typeof executeScopedTurn>[4]['bindRetained'];
}>;

/**
 * Owns construction and exact-slot reservation for an already admitted scoped
 * request. The controller remains the sole cross-role admission and retirement
 * authority through the narrow current and retire ports.
 */
export function admitScopedRetrieval(
  engine: Engine,
  selection: ScopeSelector,
  request: ScopedSearch,
  retained: RetainedScopedTurn | undefined,
  host: ScopedAdmissionPort,
): ScopedRetrievalTurn {
  const abort = new AbortController();
  let context;
  try {
    context = bindActiveDeadline(
      { signal: abort.signal, deadlineUnixMs: Date.now() + SCOPED_RETRIEVAL_TIMEOUT_MS },
      SCOPED_RETRIEVAL_TIMEOUT_MS,
    );
  } catch {
    return Object.freeze({ result: Promise.resolve(failure('TIMEOUT')), cancel: () => {} });
  }
  let finish!: ActiveScopedRetrieval['finish'];
  const result = new Promise<ApiResult<SearchResponse>>((resolve) => {
    finish = resolve;
  });
  const operation = new ScopedOperationLifecycle<ApiResult<SearchResponse>, RetainedScopedTurn>({
    abort,
    context,
    ...host.revisions(),
    resolve: finish,
    retained,
  });
  // Reserve before any engine or settings callback can reenter.
  host.reserve(operation);
  const check = (): void => {
    remainingOperationMs(context);
    if (!host.current(operation)) throw new StandaloneError('SUPERSEDED');
  };
  const retire = (code: string): void => host.retire(operation, code);
  operation.setTimeout(() => retire('TIMEOUT'), SCOPED_RETRIEVAL_TIMEOUT_MS);
  void executeScopedTurn(operation, engine, selection, request, {
    check,
    configBinding: () => host.configurationBinding(),
    retire,
    finish,
    release: (operation) => host.release(operation),
    bindRetained: host.bindRetained,
  });
  return Object.freeze({ result, cancel: () => retire('CANCELLED') });
}
