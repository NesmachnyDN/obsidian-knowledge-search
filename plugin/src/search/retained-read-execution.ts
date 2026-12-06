import { ProviderFailure, type ProviderConfig } from '../ai/contracts';
import { deadlineFailure } from '../ai/active-deadline';
import { StandaloneError } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { RerankPort } from './optional-evidence-contracts';
import type {
  ActiveScopedRetrieval,
  Engine,
  CompletedChatTurn,
  RetainedScopedView,
} from './retained-chat-contracts';
import type { RetainedChatSession } from './retained-chat-session-owner';
import type { NavigationAuthority } from './navigation';
import { verifyRetainedHistory } from './retained-history-verification';
import { failure, type ApiResult } from './controller-result';

type RetainedReadPort = Readonly<{
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
}>;
type HistoryReadPort<T> = RetainedReadPort &
  Readonly<{
    check(): void;
    clear(): void;
    finish(result: ApiResult<T>): void;
    compatible(entry: RetainedChatSession, scope: ScopeSnapshot, config: ProviderConfig): boolean;
    touch(): void;
    release(operation: ActiveScopedRetrieval): void;
  }>;
export async function executeHistoryRead<T>(
  operation: ActiveScopedRetrieval,
  engine: Engine,
  port: RerankPort,
  entry: RetainedChatSession,
  history: readonly CompletedChatTurn[],
  complete: (
    history: readonly CompletedChatTurn[],
    authority: NavigationAuthority,
  ) => T | Promise<T>,
  host: HistoryReadPort<T>,
): Promise<void> {
  const { check, clear, finish } = host;
  const { abort, context } = operation;
  try {
    check();
    const scope = await engine.captureChatScope!(
      structuredClone(history[0]!.lineage.selector),
      abort.signal,
    );
    check();
    const compatible = (): void => {
      check();
      const pref = port.config();
      if (
        pref.state !== 'configured' ||
        port.scopeId() !== scope.snapshot.rootId ||
        !scope.current() ||
        !host.compatible(entry, scope.snapshot, pref)
      )
        throw new ProviderFailure('SOURCE_STALE');
      check();
    };
    await verifyRetainedHistory(
      {
        operation,
        current: compatible,
        history,
        scope: { snapshot: scope.snapshot, verify: () => scope.verify() },
        citations: { verify: (citation) => port.verify(citation) },
      },
      async (authority) => {
        const value = await complete(history, authority);
        compatible();
        host.touch();
        operation.clearTimeout();
        operation.finishWork();
        host.release(operation);
        finish({ apiVersion: 1, ok: true, value });
      },
    );
  } catch (error) {
    if (!operation.retired) {
      clear();
      const reason =
        deadlineFailure(context)?.code ??
        (error instanceof ProviderFailure || error instanceof StandaloneError
          ? error.code
          : 'SOURCE_STALE');
      host.retire(operation, reason);
    }
  } finally {
    operation.finishWork();
    host.releaseRetired();
  }
}
export function readRetainedTurn(
  operation: ActiveScopedRetrieval | undefined,
  host: RetainedReadPort,
): Promise<ApiResult<RetainedScopedView>> {
  if (!operation) return Promise.resolve(failure('SUPERSEDED'));
  if (operation.inFlight) return Promise.resolve(failure('BUSY'));
  const retained = operation.retained!;
  const { lease, response, check } = retained;
  if (!lease || !response || !check) return Promise.resolve(failure('INTERNAL_FAILURE'));
  operation.startWork();
  const result = new Promise<ApiResult<RetainedScopedView>>((resolve) => {
    retained.finishRead = resolve;
  });
  void (async () => {
    try {
      await operation.read(check, () => lease.verify());
      const detached = structuredClone({ scope: lease.snapshot, response });
      check();
      retained.finishRead?.({ apiVersion: 1, ok: true, value: detached });
    } catch (error) {
      const code =
        deadlineFailure(operation.context)?.code ??
        (error instanceof StandaloneError || error instanceof ProviderFailure
          ? error.code
          : 'INTERNAL_FAILURE');
      host.retire(operation, code);
    } finally {
      retained.finishRead = undefined;
      operation.finishWork();
      host.releaseRetired();
    }
  })();
  return result;
}
