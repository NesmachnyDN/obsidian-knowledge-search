import { ProviderFailure } from '../ai/contracts';
import { remainingOperationMs } from '../ai/active-deadline';
import { StandaloneError, type EvidenceHit } from '../standalone/contracts';
import type { RerankPort } from './optional-evidence-contracts';
import { chatFailure, type ApiResult } from './controller-result';
import type { NavigationAuthority } from './navigation';
import {
  MAX_CHAT_SESSIONS,
  type Engine,
  type RetainedChatSessionOwner,
  type RetainedChatTurnOwner,
  type RetainedScopedRetrievalTurn,
  type ActiveScopedRetrieval,
  type CompletedChatTurn,
  type RetainedScopedView,
} from './retained-chat-contracts';
import type { RetainedChatSessionStore } from './retained-chat-session-owner';
import { RetainedGenerationLifecycle } from './retained-generation-lifecycle';
import type { ScopedChatOwner } from './scoped-chat-owner';
import { readRetainedTurn } from './retained-read-execution';

type RetainedSessionPort = Readonly<{
  disposed(): boolean;
  enabled(): boolean;
  paused(): boolean;
  observeSource(): boolean;
  revision(): number;
  sourceRevision(): number;
  engine(): Engine | undefined;
  generationPort(): RerankPort | undefined;
  sharedTransition(): boolean;
  historyBusy(): boolean;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
  navigate(hit: EvidenceHit, authority: NavigationAuthority): Promise<void>;
}>;

/** Session identity, history metadata and verified history/navigation over the
 * existing session store and single physical scoped slot. No new authority. */
export class RetainedSessionWorkflow {
  constructor(
    private readonly sessions: RetainedChatSessionStore,
    private readonly scoped: Pick<ScopedChatOwner, 'current' | 'start' | 'readHistory'>,
    private readonly host: RetainedSessionPort,
  ) {}
  openRetainedChatSession(): RetainedChatSessionOwner {
    if (this.host.disposed()) throw new ProviderFailure('DISABLED');
    const session = this.sessions.open(MAX_CHAT_SESSIONS, this.scoped.current?.retained?.session);
    if (!session) throw new ProviderFailure('LIMIT_EXCEEDED');
    return session;
  }
  closeRetainedChatSession(session: RetainedChatSessionOwner): void {
    if (!this.sessions.close(session)) return;
    const operation = this.scoped.current;
    if (operation?.retained?.session === session) this.host.retire(operation, 'CANCELLED');
  }
  /** Prior IDs are host-issued opaque completed-question IDs only. */
  startRetainedChatTurn(
    session: RetainedChatSessionOwner,
    selector: unknown,
    input: unknown,
    priorQuestionIds: unknown = [],
  ): RetainedScopedRetrievalTurn {
    const owner = this.sessions.issueTurn(session) ?? Object.freeze({});
    let priorIds: readonly string[];
    try {
      priorIds = this.sessions.selectedPriorIds(session, priorQuestionIds);
    } catch {
      return Object.freeze({ owner, result: Promise.resolve(chatFailure('DISCLOSURE_DENIED')) });
    }
    const turn = this.scoped.start(selector, input, {
      session,
      owner,
      priorIds,
      generation: new RetainedGenerationLifecycle(),
    });
    return Object.freeze({ owner, result: turn.result });
  }
  ownedRetainedTurn(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): ActiveScopedRetrieval | undefined {
    const operation = this.scoped.current;
    return !this.host.disposed() &&
      this.sessions.has(session) &&
      operation &&
      !operation.retired &&
      operation.retained?.session === session &&
      operation.retained.owner === owner
      ? operation
      : undefined;
  }
  /** Presentation-only ownership check; never grants disclosure or reads sources. */
  retainedChatTurnCurrent(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): boolean {
    if (!this.host.observeSource()) return false;
    const operation = this.ownedRetainedTurn(session, owner);
    if (
      !operation ||
      operation.revision !== this.host.revision() ||
      operation.sourceRevision !== this.host.sourceRevision()
    )
      return false;
    try {
      return remainingOperationMs(operation.context) > 0;
    } catch {
      return false;
    }
  }
  cancelRetainedChatTurn(session: RetainedChatSessionOwner, owner: RetainedChatTurnOwner): void {
    const operation = this.ownedRetainedTurn(session, owner);
    if (operation) this.host.retire(operation, 'CANCELLED');
  }
  /** Metadata only. Content requires the fresh, local verified read below. */
  readRetainedChatHistory(
    session: RetainedChatSessionOwner,
  ): readonly Pick<CompletedChatTurn, 'id' | 'questionDigest' | 'completedAt'>[] {
    if (!this.host.observeSource()) return [];
    const entry = this.sessions.get(session);
    if (!entry || this.host.disposed()) throw new ProviderFailure('CANCELLED');
    this.sessions.touch(session, entry.history, Date.now());
    return entry.history.map(({ id, questionDigest, completedAt }) => ({
      id,
      questionDigest,
      completedAt,
    }));
  }
  /** Same physical slot as retained retrieval. A historical proof is not a
   * grant; local display reauthenticates exact membership, originals and spans. */
  readVerifiedRetainedChatHistory(
    session: RetainedChatSessionOwner,
  ): Promise<ApiResult<readonly CompletedChatTurn[]>> {
    return this.withVerifiedRetainedChatHistory(
      session,
      { apiVersion: 1, ok: true, value: [] },
      (history) => structuredClone(history),
    );
  }
  /** Never accept a UI-supplied path, span or citation object. */
  openRetainedChatCitation(
    session: RetainedChatSessionOwner,
    turnId: string,
    claimIndex: number,
    citationIndex: number,
  ): Promise<ApiResult<null>> {
    const lookup = (history: readonly CompletedChatTurn[]) =>
      history.find((turn) => turn.id === turnId)?.claims[claimIndex]?.citations[citationIndex];
    const entry = this.sessions.get(session);
    if (
      !entry ||
      typeof turnId !== 'string' ||
      !Number.isSafeInteger(claimIndex) ||
      claimIndex < 0 ||
      !Number.isSafeInteger(citationIndex) ||
      citationIndex < 0 ||
      !lookup(entry.history)
    )
      return Promise.resolve(chatFailure('NAVIGATION_REJECTED'));
    return this.withVerifiedRetainedChatHistory(
      session,
      chatFailure('NAVIGATION_REJECTED'),
      async (history, authority) => {
        const hit = lookup(history);
        if (!hit) throw new StandaloneError('NAVIGATION_REJECTED');
        authority.current();
        await this.host.navigate(structuredClone(hit), authority);
        authority.current();
        return null;
      },
    );
  }
  private withVerifiedRetainedChatHistory<T>(
    session: RetainedChatSessionOwner,
    empty: ApiResult<T>,
    complete: (
      history: readonly CompletedChatTurn[],
      authority: NavigationAuthority,
    ) => T | Promise<T>,
  ): Promise<ApiResult<T>> {
    const entry = this.sessions.get(session),
      engine = this.host.engine(),
      port = this.host.generationPort();
    if (
      !entry ||
      this.host.disposed() ||
      !this.host.enabled() ||
      this.host.paused() ||
      this.host.sharedTransition()
    )
      return Promise.resolve(chatFailure('CANCELLED'));
    if (!entry.history.length) return Promise.resolve(empty);
    if (!engine?.captureChatScope || !port) return Promise.resolve(chatFailure('NOT_READY'));
    if (this.host.historyBusy()) return Promise.resolve(chatFailure('BUSY'));
    return this.scoped.readHistory(engine, port, entry, entry.history, session, complete);
  }
  readRetainedChatTurn(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): Promise<ApiResult<RetainedScopedView>> {
    return readRetainedTurn(this.ownedRetainedTurn(session, owner), {
      retire: (operation, code) => this.host.retire(operation, code),
      releaseRetired: () => this.host.releaseRetired(),
    });
  }
}
