import {
  ProviderFailure,
  type ProviderConfig,
  type CallContext,
  type CredentialResolver,
} from '../ai/contracts';
import type { Classification } from '../ai/disclosure';
import type { EvidenceGenerator, GeneratedEvidenceClaim } from '../ai/generation-evidence';
import type {
  GenerationCredentialAuthority,
  GenerationCredentialStamp,
} from '../ai/generation-credential';
import type {
  GenerationPolicyGate,
  GenerationPolicyBinding,
  GenerationPolicyPort,
} from '../ai/generation-policy';
import type { EvidenceHit } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { RerankPort } from './optional-evidence-contracts';
import type { ApiResult } from './controller-result';
import type {
  ActiveScopedRetrieval,
  Engine,
  RetainedScopedTurn,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
} from './retained-chat-contracts';
import type { RetainedChatSession, RetainedChatSessionStore } from './retained-chat-session-owner';
import type {
  RetainedChatClassificationDraft,
  RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';
import { retainedPolicyInput } from './retained-generation-projection';
import { RetainedGenerationChecks } from './retained-generation-checks';
import {
  createRetainedDraft,
  attestRetainedDraft,
  type RetainedDraftPort,
} from './retained-generation-draft';
import {
  prepareRetainedGeneration,
  type RetainedPreparationPort,
} from './retained-generation-prepare';
import { confirmRetainedGeneration } from './retained-generation-confirm';
import { bindRetainedCredential } from './retained-credential-workflow';
import { prepareCompletedTurn } from './retained-history-publication';

type RetainedGenerationPort = Readonly<{
  sessions: Pick<RetainedChatSessionStore, 'get' | 'has' | 'commit' | 'clearHistory'>;
  selectedPolicy(): GenerationPolicyPort | undefined;
  policyGate(): Pick<GenerationPolicyGate, 'evaluate'>;
  credential(): Pick<
    GenerationCredentialAuthority,
    'current' | 'revoke' | 'begin' | 'complete' | 'secret'
  >;
  generator(): Pick<EvidenceGenerator, 'run'>;
  resolver(): CredentialResolver | undefined;
  engine(): Engine | undefined;
  generationPort(): RerankPort | undefined;
  revision(): number;
  sourceRevision(): number;
  disposed(): boolean;
  ownedTurn(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): ActiveScopedRetrieval | undefined;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
  nextSequence(): number;
}>;

/** Retained generation composition over the exact existing scoped turn.
 * No independent mutable draft, preview, credential, history or provider gate. */
export class RetainedGenerationWorkflow {
  private readonly checks: RetainedGenerationChecks;
  constructor(private readonly host: RetainedGenerationPort) {
    this.checks = new RetainedGenerationChecks({
      sessions: this.host.sessions,
      selectedPolicy: () => this.host.selectedPolicy(),
      sourceRevision: () => this.host.sourceRevision(),
      generationPort: () => this.host.generationPort(),
      ownedTurn: (session, owner) => this.host.ownedTurn(session, owner),
      credentialCurrent: (owner, binding, stamp) =>
        this.host.credential().current(owner, binding, stamp),
      clearHistory: (session) => {
        this.host.sessions.clearHistory(session);
      },
      retire: (operation, code) => this.host.retire(operation, code),
    });
  }
  historyCompatible(
    entry: RetainedChatSession,
    scope: ScopeSnapshot,
    config: ProviderConfig,
  ): boolean {
    return this.checks.historyCompatible(entry, scope, config);
  }
  private async evaluateRetainedGenerationPolicy(
    preview: Pick<
      RetainedChatGenerationPreview,
      'config' | 'scopeId' | 'scopeDigest' | 'composedQuestion'
    >,
    scope: ScopeSnapshot,
    hits: readonly EvidenceHit[],
    stamp: GenerationCredentialStamp,
    context: CallContext,
    current: () => boolean,
  ): Promise<GenerationPolicyBinding> {
    const port = this.host.selectedPolicy();
    if (!port) throw new ProviderFailure('DISCLOSURE_DENIED');
    const input = retainedPolicyInput(preview, scope, hits, stamp, context);
    return this.host
      .policyGate()
      .evaluate(
        port,
        input,
        context,
        () => current() && this.host.selectedPolicy() === port && current(),
      );
  }
  private prepareCompletedTurn(
    session: RetainedChatSessionOwner,
    retained: RetainedScopedTurn,
    preview: RetainedChatGenerationPreview,
    claims: readonly GeneratedEvidenceClaim[],
    policyPort: GenerationPolicyPort | undefined,
    historyRevision: string | null,
  ): () => boolean {
    return prepareCompletedTurn(session, retained, preview, claims, policyPort, historyRevision, {
      sessions: this.host.sessions,
      engine: () => this.host.engine(),
      generationPort: () => this.host.generationPort(),
      revision: () => this.host.revision(),
      sourceRevision: () => this.host.sourceRevision(),
      disposed: () => this.host.disposed(),
      compatible: (entry, scope, config) => this.checks.historyCompatible(entry, scope, config),
      selectedPolicy: () => this.host.selectedPolicy(),
      historyRevision: (scope, config, policy) =>
        this.checks.historyRevision(scope, config, policy),
      clearHistory: (session) => this.host.sessions.clearHistory(session),
    });
  }
  /** Classifications are explicit, per detached item attestations. */
  createRetainedChatClassificationDraft(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    stamp: GenerationCredentialStamp,
  ): RetainedChatClassificationDraft {
    return createRetainedDraft(
      this.host.ownedTurn(session, owner),
      stamp,
      this.retainedDraftPort(),
    );
  }
  attestRetainedChatClassification(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
    itemId: string,
    classification: Classification | 'blocked',
  ): RetainedChatClassificationDraft {
    return attestRetainedDraft(
      this.host.ownedTurn(session, owner),
      draft,
      itemId,
      classification,
      this.retainedDraftPort(),
    );
  }
  private retainedDraftPort(): RetainedDraftPort {
    return {
      current: (operation, retained, stamp) => this.checks.current(operation, retained, stamp),
      retire: (operation, code) => this.host.retire(operation, code),
      releaseRetired: () => this.host.releaseRetired(),
      clearHistory: (session) => this.host.sessions.clearHistory(session),
      selectedPolicy: () => this.host.selectedPolicy(),
      nextSequence: () => this.host.nextSequence(),
    };
  }
  prepareRetainedChatGeneration(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
  ): Promise<RetainedChatGenerationPreview> {
    return prepareRetainedGeneration(
      this.host.ownedTurn(session, owner),
      draft,
      this.retainedPreparationPort(),
    );
  }
  private retainedPreparationPort(): RetainedPreparationPort {
    return {
      current: (operation, retained, stamp) => this.checks.current(operation, retained, stamp),
      selectedPolicy: () => this.host.selectedPolicy(),
      historyRevision: (scope, config, policy) =>
        this.checks.historyRevision(scope, config, policy),
      evaluatePolicy: (...args) => this.evaluateRetainedGenerationPolicy(...args),
      retire: (operation, code) => this.host.retire(operation, code),
      releaseRetired: () => this.host.releaseRetired(),
    };
  }
  /** One-shot trusted-host consent. The response is detached verified claims. */
  confirmRetainedChatGeneration(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    preview: RetainedChatGenerationPreview,
  ): Promise<ApiResult<readonly GeneratedEvidenceClaim[]>> {
    return confirmRetainedGeneration(this.host.ownedTurn(session, owner), owner, preview, {
      ...this.retainedPreparationPort(),
      generator: this.host.generator(),
      credential: this.host.credential(),
      preparePublication: (retained, preview, claims, policy, revision) =>
        this.prepareCompletedTurn(session, retained, preview, claims, policy, revision),
      publicationCurrent: (operation) =>
        !this.host.disposed() &&
        this.host.revision() === operation.revision &&
        this.host.sourceRevision() === operation.sourceRevision &&
        this.host.sessions.has(session),
    });
  }
  /** Trusted host input boundary. No provider I/O, grant, or secret is returned.
   * A resolver is injected by the host, never selected by a turn caller. */
  bindRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    token: string,
  ): Promise<GenerationCredentialStamp> {
    return this.bindRetainedCredential(session, owner, { token });
  }
  resolveRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): Promise<GenerationCredentialStamp> {
    return this.bindRetainedCredential(session, owner);
  }
  clearRetainedGenerationCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): void {
    const operation = this.host.ownedTurn(session, owner);
    if (!operation) return;
    this.host.credential().revoke(owner);
    this.host.sessions.clearHistory(session);
    operation.retained!.generation.clear();
    // An outstanding resolver may not be replaced until physically settled.
    if (
      operation.retained?.rejectCredential ||
      operation.retained?.generation.busy ||
      operation.retained?.prior?.length
    )
      this.host.retire(operation, 'CANCELLED');
  }
  private bindRetainedCredential(
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    input?: { token: string },
  ): Promise<GenerationCredentialStamp> {
    return bindRetainedCredential(this.host.ownedTurn(session, owner), session, owner, input, {
      credential: this.host.credential(),
      generationPort: () => this.host.generationPort(),
      resolver: () => this.host.resolver(),
      clearHistory: (session) => this.host.sessions.clearHistory(session),
      retire: (operation, code) => this.host.retire(operation, code),
      releaseRetired: () => this.host.releaseRetired(),
    });
  }
}
