import { cancelActiveDeadline, remainingOperationMs } from '../ai/active-deadline';
import { ProviderFailure, type ProviderConfig } from '../ai/contracts';
import { configDigest } from '../ai/disclosure';
import { StandaloneError } from '../standalone/contracts';
import type { ScopeSnapshot, ScopeSelector, ScopedSearch } from '../standalone/chat-scope';
import type { RerankPort } from './optional-evidence-contracts';
import { failure, type ApiResult } from './controller-result';
import type {
  ActiveScopedRetrieval,
  CompletedChatTurn,
  Engine,
  RetainedChatSessionOwner,
  RetainedScopedTurn,
  ScopedRetrievalTurn,
} from './retained-chat-contracts';
import type { RetainedChatSession, RetainedChatSessionStore } from './retained-chat-session-owner';
import type { NavigationAuthority } from './navigation';
import { parseScopedRequest } from './search-input';
import { ScopedRetrievalSlot } from './scoped-retrieval-owner';
import { admitScopedRetrieval } from './scoped-admission-workflow';
import { bindRetainedRetrieval } from './scoped-turn-execution';
import { readVerifiedHistory } from './verified-history-read-workflow';

export type ScopedTurnAdmission = { engine: Engine } | { code: string };
type ScopedChatPort = Readonly<{
  sessions: Pick<RetainedChatSessionStore, 'get' | 'touch' | 'clearHistory'>;
  compatible(entry: RetainedChatSession, scope: ScopeSnapshot, config: ProviderConfig): boolean;
  revisions(): { revision: number; sourceRevision: number };
  sourceRevision(): number;
  generationPort(): RerankPort | undefined;
  admit(retained: RetainedScopedTurn | undefined): ScopedTurnAdmission;
  turnCurrent(
    operation: ActiveScopedRetrieval,
    engine: Engine,
    retained: RetainedScopedTurn | undefined,
  ): boolean;
  historyCurrent(operation: ActiveScopedRetrieval, engine: Engine, port: RerankPort): boolean;
  revokeCredential(owner: object): void;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
  enqueueAbort(operation: ActiveScopedRetrieval): void;
}>;

function rejected(code: string): ScopedRetrievalTurn {
  return Object.freeze({ result: Promise.resolve(failure(code)), cancel: () => {} });
}

/** One physical scoped slot for retrieval and verified history. Logical
 * revocation is exact; only the shared controller may drain the abort ledger.
 * Cross-role admission and source/publication authority remain host-owned. */
export class ScopedChatOwner {
  private readonly slot = new ScopedRetrievalSlot<ActiveScopedRetrieval>();

  constructor(private readonly host: ScopedChatPort) {}

  get current(): ActiveScopedRetrieval | undefined {
    return this.slot.current;
  }

  start(selector: unknown, input: unknown, retained?: RetainedScopedTurn): ScopedRetrievalTurn {
    let request: ScopedSearch, selection: ScopeSelector;
    try {
      ({ request, selection } = parseScopedRequest(selector, input));
    } catch (error) {
      return rejected(error instanceof StandaloneError ? error.code : 'INVALID_REQUEST');
    }
    const admission = this.host.admit(retained);
    if ('code' in admission) return rejected(admission.code);
    const engine = admission.engine;
    return admitScopedRetrieval(engine, selection, request, retained, {
      revisions: () => this.host.revisions(),
      reserve: (operation) => this.slot.reserve(operation),
      current: (operation) =>
        this.current === operation &&
        !operation.retired &&
        this.host.turnCurrent(operation, engine, retained) &&
        !operation.abort.signal.aborted,
      configurationBinding: () => this.configurationBinding(),
      retire: (operation, code) => this.host.retire(operation, code),
      release: (operation) => this.slot.release(operation),
      bindRetained: (retained, lease, detached, config, generation, current) =>
        bindRetainedRetrieval(
          retained,
          lease,
          detached,
          request.query,
          config,
          generation,
          current,
          {
            sessions: this.host.sessions,
            preference: () => this.host.generationPort()?.config(),
            compatible: (entry, scope, config) => this.host.compatible(entry, scope, config),
            clearHistory: (session) => {
              this.host.sessions.clearHistory(session);
            },
            sourceRevision: () => this.host.sourceRevision(),
          },
        ),
    });
  }

  private configurationBinding(): string {
    const pref = this.host.generationPort()?.config();
    return JSON.stringify([
      pref?.state === 'configured' ? configDigest('generation', pref) : (pref?.state ?? null),
      this.host.generationPort()?.scopeId() ?? null,
    ]);
  }

  readHistory<T>(
    engine: Engine,
    port: RerankPort,
    entry: RetainedChatSession,
    history: readonly CompletedChatTurn[],
    session: RetainedChatSessionOwner,
    complete: (
      history: readonly CompletedChatTurn[],
      authority: NavigationAuthority,
    ) => T | Promise<T>,
  ): Promise<ApiResult<T>> {
    return readVerifiedHistory(engine, port, entry, history, session, complete, {
      revisions: () => this.host.revisions(),
      reserve: (operation) => this.slot.reserve(operation),
      current: (operation) => {
        remainingOperationMs(operation.context);
        if (
          this.current !== operation ||
          operation.retired ||
          !this.host.historyCurrent(operation, engine, port) ||
          this.host.sessions.get(session) !== entry ||
          entry.history !== history
        )
          throw new ProviderFailure('CANCELLED');
      },
      clear: () => {
        if (this.host.sessions.get(session) === entry && entry.history === history)
          this.host.sessions.clearHistory(session);
      },
      compatible: (entry, scope, config) => this.host.compatible(entry, scope, config),
      touch: () => {
        this.host.sessions.touch(session, history, Date.now());
      },
      release: (operation) => this.slot.release(operation),
      retire: (operation, code) => this.host.retire(operation, code),
      releaseRetired: () => this.host.releaseRetired(),
    });
  }

  releaseRetired(retirementRunning: boolean): void {
    this.slot.releaseRetired(retirementRunning);
  }

  revoke(operation: ActiveScopedRetrieval | undefined, code: string): boolean {
    if (!operation || this.current !== operation || !operation.seal()) return false;
    const reason = cancelActiveDeadline(operation.context);
    const result = failure(reason.code === 'TIMEOUT' ? 'TIMEOUT' : code);
    const retained = operation.retained;
    if (retained) this.revokeRetained(retained, result, reason.code);
    operation.finish(result);
    // Transfer the exact pin only after logical retirement is complete.
    this.host.enqueueAbort(operation);
    return true;
  }

  private revokeRetained(
    retained: RetainedScopedTurn,
    result: ReturnType<typeof failure>,
    reason: string,
  ): void {
    const finishRead = retained.finishRead;
    const rejectCredential = retained.rejectCredential,
      rejectPreview = retained.rejectPreview;
    this.host.revokeCredential(retained.owner);
    retained.rejectCredential = undefined;
    retained.rejectPreview = undefined;
    retained.configuration = undefined;
    retained.question = undefined;
    retained.prior = undefined;
    retained.priorIds = undefined;
    retained.generation.clear();
    retained.lease = undefined;
    retained.response = undefined;
    retained.check = undefined;
    retained.finishRead = undefined;
    finishRead?.(result);
    rejectCredential?.(new ProviderFailure(reason === 'TIMEOUT' ? 'TIMEOUT' : 'CANCELLED'));
    rejectPreview?.(new ProviderFailure(reason === 'TIMEOUT' ? 'TIMEOUT' : 'CANCELLED'));
  }
}
