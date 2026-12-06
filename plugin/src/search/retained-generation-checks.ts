import { ProviderFailure, type ProviderConfig } from '../ai/contracts';
import { pilotConfig } from '../ai/loopback-rerank';
import { configDigest } from '../ai/disclosure';
import type { GenerationCredentialStamp } from '../ai/generation-credential';
import type { GenerationHistoryScope, GenerationPolicyPort } from '../ai/generation-policy';
import { hash, isDigest, StandaloneError } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { ChatScopeLease } from '../standalone/engine';
import type { RerankPort } from './optional-evidence-contracts';
import type {
  ActiveScopedRetrieval,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
  RetainedScopedTurn,
} from './retained-chat-contracts';
import type { RetainedChatSession, RetainedChatSessionStore } from './retained-chat-session-owner';

type RetainedChecksPort = Readonly<{
  sessions: Pick<RetainedChatSessionStore, 'get'>;
  selectedPolicy(): GenerationPolicyPort | undefined;
  sourceRevision(): number;
  generationPort(): RerankPort | undefined;
  ownedTurn(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): ActiveScopedRetrieval | undefined;
  credentialCurrent(owner: object, binding: string, stamp: GenerationCredentialStamp): boolean;
  clearHistory(session: RetainedChatSessionOwner): void;
  retire(operation: ActiveScopedRetrieval, code: string): void;
}>;

function historyPolicyScope(scope: ScopeSnapshot, config: ProviderConfig): GenerationHistoryScope {
  return {
    role: 'generation',
    config,
    scopeId: scope.rootId,
    scopeBinding: hash(JSON.stringify(scope)),
    scopeSources: scope.sources,
    sources: [],
  };
}

/** Validates the existing exact retained turn and history. Owns no slot,
 * policy, credential, history, source state or retirement authority. */
export class RetainedGenerationChecks {
  constructor(private readonly host: RetainedChecksPort) {}

  historyRevision(
    scope: ScopeSnapshot,
    config: ProviderConfig,
    port: GenerationPolicyPort | undefined,
  ): string | null {
    if (this.host.selectedPolicy() !== port) throw new ProviderFailure('CANCELLED');
    if (!port) return null;
    const revision = port.historyRevision?.(historyPolicyScope(scope, config));
    if (!isDigest(revision) || this.host.selectedPolicy() !== port)
      throw new ProviderFailure('CANCELLED');
    return revision;
  }

  historyCompatible(
    entry: RetainedChatSession,
    scope: ScopeSnapshot,
    config: ProviderConfig,
  ): boolean {
    if (!entry.history.length) return true;
    try {
      const policy = this.host.selectedPolicy(),
        scopeDigest = hash(JSON.stringify(scope));
      const configuration = JSON.stringify([configDigest('generation', config), scope.rootId]);
      if (
        entry.policyPort !== policy ||
        !entry.history.every(
          (turn) =>
            turn.scopeDigest === scopeDigest &&
            turn.sourceRevision === this.host.sourceRevision() &&
            turn.generationId === scope.generationId &&
            turn.configuration === configuration,
        )
      )
        return false;
      const revision = this.historyRevision(scope, config, policy);
      return entry.history.every((turn) => turn.lineage.policyRevision === revision);
    } catch {
      return false;
    }
  }

  current(
    operation: ActiveScopedRetrieval,
    retained: RetainedScopedTurn,
    stamp: GenerationCredentialStamp,
  ): { config: ProviderConfig; binding: string; scopeId: string; port: RerankPort } {
    try {
      const check = retained.check,
        lease = retained.lease,
        pinned = retained.configuration;
      if (!check || !lease || !pinned || !operation.inFlight)
        throw new ProviderFailure('CANCELLED');
      check();
      const { config, binding, scopeId, port } = this.requireConfiguration(lease, pinned);
      check();
      if (
        this.host.ownedTurn(retained.session, retained.owner) !== operation ||
        retained.check !== check ||
        retained.lease !== lease ||
        retained.configuration !== pinned ||
        !this.host.credentialCurrent(retained.owner, binding, stamp)
      )
        throw new ProviderFailure('CANCELLED');
      this.requirePriorHistory(retained, lease, config, check);
      return { config, binding, scopeId, port };
    } catch (error) {
      this.host.clearHistory(retained.session);
      this.host.retire(
        operation,
        error instanceof ProviderFailure || error instanceof StandaloneError
          ? error.code
          : 'CANCELLED',
      );
      throw error instanceof ProviderFailure ? error : new ProviderFailure('CANCELLED');
    }
  }

  private requireConfiguration(
    lease: ChatScopeLease,
    pinned: string,
  ): { config: ProviderConfig; binding: string; scopeId: string; port: RerankPort } {
    const port = this.host.generationPort(),
      preference = port?.config();
    if (!port || preference?.state !== 'configured') throw new ProviderFailure('NOT_READY');
    const config = structuredClone(pilotConfig(preference)),
      binding = configDigest('generation', config);
    const scopeId = port.scopeId();
    if (
      !isDigest(scopeId) ||
      scopeId !== lease.snapshot.rootId ||
      JSON.stringify([binding, scopeId]) !== pinned
    )
      throw new ProviderFailure('CANCELLED');
    return { config, binding, scopeId, port };
  }

  private requirePriorHistory(
    retained: RetainedScopedTurn,
    lease: ChatScopeLease,
    config: ProviderConfig,
    check: () => void,
  ): void {
    const entry = this.host.sessions.get(retained.session),
      history = entry?.history;
    if (
      retained.prior?.length &&
      (!entry ||
        !this.historyCompatible(entry, lease.snapshot, config) ||
        entry.history !== history)
    )
      throw new ProviderFailure('CANCELLED');
    check();
    if (
      retained.prior?.some(
        (item) =>
          !history?.some(
            (turn) =>
              turn.id === item.id &&
              turn.questionDigest === item.questionDigest &&
              turn.question === item.question,
          ),
      )
    )
      throw new ProviderFailure('CANCELLED');
  }
}
