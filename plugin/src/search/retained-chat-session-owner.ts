import { ProviderFailure } from '../ai/contracts';
import type { GenerationPolicyPort } from '../ai/generation-policy';
import type {
  CompletedChatTurn,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
} from './retained-chat-contracts';

export type RetainedChatSession = {
  readonly owner: RetainedChatSessionOwner;
  readonly history: readonly CompletedChatTurn[];
  readonly lastUsed: number;
  readonly policyPort?: GenerationPolicyPort;
};

type SessionState = {
  history: readonly CompletedChatTurn[];
  lastUsed: number;
  policyPort?: GenerationPolicyPort;
  view: RetainedChatSession;
};

/** Owns opaque local chat identities and bounded local history only. Retrieval
 * admission remains with ScopedRetrievalOwner; neither identity is a lease. */
export class RetainedChatSessionStore {
  private readonly sessions = new Map<RetainedChatSessionOwner, SessionState>();

  open(
    limit: number,
    active: RetainedChatSessionOwner | undefined,
  ): RetainedChatSessionOwner | undefined {
    if (this.sessions.size >= limit) {
      const oldest = [...this.sessions]
        .filter(([owner, entry]) => owner !== active && entry.history.length > 0)
        .sort(([, a], [, b]) => a.lastUsed - b.lastUsed)[0];
      if (!oldest) return undefined;
      this.sessions.delete(oldest[0]);
    }
    const owner = Object.freeze({});
    let state!: SessionState;
    state = {
      history: Object.freeze([]),
      lastUsed: Date.now(),
      view: Object.freeze({
        owner,
        get history(): readonly CompletedChatTurn[] {
          return state.history;
        },
        get lastUsed(): number {
          return state.lastUsed;
        },
        get policyPort(): GenerationPolicyPort | undefined {
          return state.policyPort;
        },
      }),
    };
    this.sessions.set(owner, state);
    return owner;
  }

  close(session: RetainedChatSessionOwner): boolean {
    return this.sessions.delete(session);
  }

  issueTurn(session: RetainedChatSessionOwner): RetainedChatTurnOwner | undefined {
    return this.sessions.has(session) ? Object.freeze({}) : undefined;
  }

  has(session: RetainedChatSessionOwner): boolean {
    return this.sessions.has(session);
  }

  get(session: RetainedChatSessionOwner): RetainedChatSession | undefined {
    return this.sessions.get(session)?.view;
  }

  selectedPriorIds(session: RetainedChatSessionOwner, value: unknown): readonly string[] {
    if (!Array.isArray(value) || value.length > 2 || value.some((id) => typeof id !== 'string'))
      throw new ProviderFailure('DISCLOSURE_DENIED');
    const entry = this.get(session);
    if (
      new Set(value).size !== value.length ||
      !value.every((id) => entry?.history.some((turn) => turn.id === id))
    )
      throw new ProviderFailure('DISCLOSURE_DENIED');
    return Object.freeze([...value]);
  }

  clearHistory(
    session: RetainedChatSessionOwner | undefined,
    expected?: readonly CompletedChatTurn[],
  ): boolean {
    const entry = session && this.sessions.get(session);
    if (!entry || (expected && entry.history !== expected)) return false;
    entry.history = Object.freeze([]);
    entry.policyPort = undefined;
    return true;
  }

  clearAllHistory(): void {
    for (const entry of this.sessions.values()) {
      entry.history = Object.freeze([]);
      entry.policyPort = undefined;
    }
  }

  commit(
    session: RetainedChatSessionOwner,
    expected: readonly CompletedChatTurn[],
    candidate: readonly CompletedChatTurn[],
    policyPort: GenerationPolicyPort | undefined,
    lastUsed: number,
    maxBytes: number,
    serializedBytes: (history: readonly CompletedChatTurn[], used: number) => number,
  ): boolean {
    const entry = this.sessions.get(session);
    if (!entry || entry.history !== expected) return false;
    const total = [...this.sessions.values()].reduce(
      (size, item) =>
        size +
        serializedBytes(
          item === entry ? candidate : item.history,
          item === entry ? lastUsed : item.lastUsed,
        ),
      0,
    );
    if (total > maxBytes) return false;
    entry.history = Object.freeze([...candidate]);
    entry.policyPort = policyPort;
    entry.lastUsed = lastUsed;
    return true;
  }

  touch(
    session: RetainedChatSessionOwner,
    expected: readonly CompletedChatTurn[],
    lastUsed: number,
  ): boolean {
    const entry = this.sessions.get(session);
    if (!entry || entry.history !== expected) return false;
    entry.lastUsed = lastUsed;
    return true;
  }

  clear(): void {
    this.sessions.clear();
  }

  get size(): number {
    return this.sessions.size;
  }
}
