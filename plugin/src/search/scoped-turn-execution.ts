import { ProviderFailure, type ProviderConfig, type ProviderPreference } from '../ai/contracts';
import { deadlineFailure } from '../ai/active-deadline';
import { hash, StandaloneError, type SearchResponse } from '../standalone/contracts';
import type { ChatScopeLease } from '../standalone/engine';
import type { ScopeSelector, ScopeSnapshot, ScopedSearch } from '../standalone/chat-scope';
import type {
  ActiveScopedRetrieval,
  CompletedChatTurn,
  Engine,
  RetainedScopedTurn,
  RetainedChatSessionOwner,
} from './retained-chat-contracts';
import type { RetainedChatSession, RetainedChatSessionStore } from './retained-chat-session-owner';
import { failure } from './controller-result';

type ScopedExecutionPort = Readonly<{
  check(): void;
  configBinding(): string;
  retire(code: string): void;
  finish: ActiveScopedRetrieval['finish'];
  release(operation: ActiveScopedRetrieval): void;
  bindRetained(
    retained: RetainedScopedTurn,
    lease: ChatScopeLease,
    detached: SearchResponse,
    config: string,
    generation: string,
    current: (lease: ChatScopeLease) => void,
  ): void;
}>;
export async function executeScopedTurn(
  operation: ActiveScopedRetrieval,
  engine: Engine,
  selection: ScopeSelector,
  request: ScopedSearch,
  host: ScopedExecutionPort,
): Promise<void> {
  const { check, configBinding, retire, finish } = host;
  const { abort, context, retained } = operation;
  try {
    check();
    const config = configBinding();
    check();
    const generation = engine.status().generationId;
    check();
    if (!generation) throw new StandaloneError('INDEX_UNAVAILABLE');
    const current = (lease: ChatScopeLease): void => {
      check();
      if (
        configBinding() !== config ||
        engine.status().generationId !== generation ||
        lease.snapshot.generationId !== generation ||
        !lease.current()
      )
        throw new StandaloneError('SCOPE_CHANGED');
      check();
    };
    const lease = await engine.captureChatScope!(selection, abort.signal);
    current(lease);
    const response = await lease.search(request);
    current(lease);
    await lease.verify();
    current(lease);
    requireScopedResponse(response, request, generation);
    const detached = structuredClone(response);
    current(lease);
    if (retained) host.bindRetained(retained, lease, detached, config, generation, current);
    finish({ apiVersion: 1, ok: true, value: detached });
  } catch (error) {
    if (!operation.retired) {
      const expired = deadlineFailure(context);
      const code =
        expired?.code ??
        (error instanceof StandaloneError || error instanceof ProviderFailure
          ? error.code
          : 'INTERNAL_FAILURE');
      if (retained) retire(code);
      else finish(failure(code));
    }
  } finally {
    operation.finishWork();
    // A successful retained turn keeps the exact slot and elapsed deadline;
    // legacy retrieval-only callers still release immediately on settlement.
    if (!retained || operation.retired || !retained.response) {
      operation.clearTimeout();
      host.release(operation);
    }
  }
}
function requireScopedResponse(
  response: SearchResponse,
  request: ScopedSearch,
  generation: string,
): void {
  if (
    response.indexGenerationId !== generation ||
    response.requestId !== request.requestId ||
    response.requestedMode !== 'lexical' ||
    response.executedMode !== 'lexical'
  )
    throw new StandaloneError('SCOPE_CHANGED');
}
type RetainedBindingPort = Readonly<{
  sessions: Pick<RetainedChatSessionStore, 'get' | 'touch'>;
  preference(): ProviderPreference | undefined;
  compatible(entry: RetainedChatSession, scope: ScopeSnapshot, config: ProviderConfig): boolean;
  clearHistory(session: RetainedChatSessionOwner): void;
  sourceRevision(): number;
}>;
/** Attach only the verified result to the original reserved turn. */
export function bindRetainedRetrieval(
  retained: RetainedScopedTurn,
  lease: ChatScopeLease,
  detached: SearchResponse,
  question: string,
  config: string,
  generation: string,
  current: (lease: ChatScopeLease) => void,
  host: RetainedBindingPort,
): void {
  // Reserve the exact verified response and lease before publishing a
  // detached copy; the shared admission slot remains continuously owned.
  retained.lease = lease;
  retained.response = structuredClone(detached);
  retained.question = question;
  retained.check = () => current(lease);
  retained.configuration = config;
  const entry = host.sessions.get(retained.session);
  const scopeDigest = hash(JSON.stringify(lease.snapshot));
  const selected = retained.priorIds ?? [];
  const pref = host.preference();
  if (
    entry?.history.length &&
    (pref?.state !== 'configured' || !host.compatible(entry, lease.snapshot, pref))
  )
    host.clearHistory(retained.session);
  current(lease);
  const stale = (turn: CompletedChatTurn): boolean =>
    turn.scopeDigest !== scopeDigest ||
    turn.configuration !== config ||
    turn.generationId !== generation ||
    turn.sourceRevision !== host.sourceRevision();
  if (entry?.history.some(stale)) host.clearHistory(retained.session);
  const prior = selected.map((id) => entry?.history.find((turn) => turn.id === id));
  if (
    !entry ||
    prior.some((turn): turn is undefined => !turn) ||
    prior.some((turn) => stale(turn!))
  ) {
    host.clearHistory(retained.session);
    throw new StandaloneError('SCOPE_CHANGED');
  }
  retained.prior = Object.freeze(
    prior.map((turn) =>
      Object.freeze({
        id: turn!.id,
        question: turn!.question,
        questionDigest: turn!.questionDigest,
      }),
    ),
  );
  host.sessions.touch(retained.session, entry.history, Date.now());
}
