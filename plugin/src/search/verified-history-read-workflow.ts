import { bindActiveDeadline } from '../ai/active-deadline';
import type { ProviderConfig } from '../ai/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { SearchResponse } from '../standalone/contracts';
import { chatFailure, type ApiResult } from './controller-result';
import { executeHistoryRead } from './retained-read-execution';
import type {
  ActiveScopedRetrieval,
  CompletedChatTurn,
  Engine,
  RetainedScopedTurn,
} from './retained-chat-contracts';
import { SCOPED_RETRIEVAL_TIMEOUT_MS } from './retained-chat-contracts';
import type { RetainedChatSession } from './retained-chat-session-owner';
import { RetainedGenerationLifecycle } from './retained-generation-lifecycle';
import { ScopedOperationLifecycle } from './scoped-retrieval-owner';
import type { NavigationAuthority } from './navigation';
import type { RerankPort } from './optional-evidence-contracts';

type VerifiedHistoryReadPort = Readonly<{
  revisions(): { revision: number; sourceRevision: number };
  reserve(operation: ActiveScopedRetrieval): void;
  current(operation: ActiveScopedRetrieval): void;
  clear(): void;
  compatible(entry: RetainedChatSession, scope: ScopeSnapshot, config: ProviderConfig): boolean;
  touch(): void;
  release(operation: ActiveScopedRetrieval): void;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
}>;

/** Starts one already-admitted retained-history read in the existing scoped slot. */
export function readVerifiedHistory<T>(
  engine: Engine,
  port: RerankPort,
  entry: RetainedChatSession,
  history: readonly CompletedChatTurn[],
  session: object,
  complete: (
    history: readonly CompletedChatTurn[],
    authority: NavigationAuthority,
  ) => T | Promise<T>,
  host: VerifiedHistoryReadPort,
): Promise<ApiResult<T>> {
  const abort = new AbortController();
  let context;
  try {
    context = bindActiveDeadline(
      { signal: abort.signal, deadlineUnixMs: Date.now() + SCOPED_RETRIEVAL_TIMEOUT_MS },
      SCOPED_RETRIEVAL_TIMEOUT_MS,
    );
  } catch {
    return Promise.resolve(chatFailure('TIMEOUT'));
  }
  let finish!: (result: ApiResult<T>) => void;
  const result = new Promise<ApiResult<T>>((resolve) => {
    finish = resolve;
  });
  const operation = new ScopedOperationLifecycle<ApiResult<SearchResponse>, RetainedScopedTurn>({
    abort,
    context,
    ...host.revisions(),
    resolve: (result) => {
      if (!result.ok) finish(result);
    },
    retained: { session, owner: Object.freeze({}), generation: new RetainedGenerationLifecycle() },
  });
  host.reserve(operation);
  const check = (): void => host.current(operation);
  const clear = (): void => host.clear();
  operation.setTimeout(() => {
    clear();
    host.retire(operation, 'TIMEOUT');
  }, SCOPED_RETRIEVAL_TIMEOUT_MS);
  void executeHistoryRead(operation, engine, port, entry, history, complete, {
    check,
    clear,
    finish,
    compatible: (entry, scope, config) => host.compatible(entry, scope, config),
    touch: () => host.touch(),
    release: (operation) => host.release(operation),
    retire: (operation, code) => host.retire(operation, code),
    releaseRetired: () => host.releaseRetired(),
  });
  return result;
}
