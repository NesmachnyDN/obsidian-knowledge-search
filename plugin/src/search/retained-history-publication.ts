import { randomUUID } from 'node:crypto';
import { ProviderFailure, type ProviderConfig } from '../ai/contracts';
import { configDigest } from '../ai/disclosure';
import type { GeneratedEvidenceClaim } from '../ai/generation-evidence';
import {
  generationPolicyPayload,
  generationPolicySourceDigest,
  type GenerationPolicyPort,
} from '../ai/generation-policy';
import { hash } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { RerankPort } from './optional-evidence-contracts';
import {
  MAX_COMPLETED_TURNS,
  MAX_STORED_QUESTION_BYTES,
  MAX_SESSION_HISTORY_BYTES,
  MAX_HISTORY_BYTES,
  type Engine,
  type ChatHistoryLineage,
  type CompletedChatTurn,
  type RetainedChatSessionOwner,
  type RetainedScopedTurn,
} from './retained-chat-contracts';
import type { RetainedChatSession, RetainedChatSessionStore } from './retained-chat-session-owner';
import type { RetainedChatGenerationPreview } from './retained-generation-lifecycle';

type HistoryPublicationPort = Readonly<{
  sessions: Pick<RetainedChatSessionStore, 'get' | 'commit'>;
  engine(): Engine | undefined;
  generationPort(): RerankPort | undefined;
  revision(): number;
  sourceRevision(): number;
  disposed(): boolean;
  compatible(entry: RetainedChatSession, scope: ScopeSnapshot, config: ProviderConfig): boolean;
  selectedPolicy(): GenerationPolicyPort | undefined;
  historyRevision(
    scope: ScopeSnapshot,
    config: ProviderConfig,
    policy: GenerationPolicyPort | undefined,
  ): string | null;
  clearHistory(session: RetainedChatSessionOwner): void;
}>;
function serializedHistoryBytes(history: readonly CompletedChatTurn[], lastUsed: number): number {
  return Buffer.byteLength(JSON.stringify({ history, lastUsed }), 'utf8');
}
export function prepareCompletedTurn(
  session: RetainedChatSessionOwner,
  retained: RetainedScopedTurn,
  preview: RetainedChatGenerationPreview,
  claims: readonly GeneratedEvidenceClaim[],
  policyPort: GenerationPolicyPort | undefined,
  historyRevision: string | null,
  host: HistoryPublicationPort,
): () => boolean {
  const entry = host.sessions.get(session);
  if (
    !entry ||
    !retained.question ||
    !retained.lease ||
    Buffer.byteLength(retained.question, 'utf8') > MAX_STORED_QUESTION_BYTES
  )
    throw new ProviderFailure('LIMIT_EXCEEDED');
  const scope = retained.lease.snapshot,
    engine = host.engine(),
    port = host.generationPort(),
    revision = host.revision();
  if (!host.compatible(entry, scope, preview.config)) {
    if (retained.prior?.length) throw new ProviderFailure('CANCELLED');
    host.clearHistory(session);
  }
  const previous = entry.history,
    completedAt = Date.now();
  const hits = retained.response!.hits;
  const sources = hits.map((hit) => ({
    sourceId: hit.sourceId,
    sourceSha256: hit.sourceSha256,
    excerptDigest: hash(hit.originalExcerpt),
  }));
  const lineage: ChatHistoryLineage = {
    version: 1,
    use: 'local-only',
    selector: structuredClone(scope.selector),
    policyRevision: historyRevision,
    policyBindingDigest: preview.policy?.bindingDigest ?? null,
    payloadDigest: generationPolicyPayload(
      preview.composedQuestion.text,
      hits.map((hit) => ({
        sourceId: hit.sourceId,
        sourceSha256: hit.sourceSha256,
        text: hit.originalExcerpt,
      })),
    ),
    sourceDigest: generationPolicySourceDigest({ role: 'generation', sources }),
    questions: [...preview.priorQuestions, preview.question].map(
      ({ id, digest, classification }) => ({ id, digest, classification }),
    ),
  };
  const turn = Object.freeze({
    id: randomUUID(),
    question: retained.question,
    questionDigest: hash(retained.question),
    claims: structuredClone(claims),
    scopeDigest: preview.scopeDigest,
    configuration: retained.configuration!,
    generationId: retained.lease.snapshot.generationId,
    sourceRevision: host.sourceRevision(),
    completedAt,
    lineage,
  });
  const candidate = [...previous, turn];
  while (
    candidate.length > MAX_COMPLETED_TURNS ||
    serializedHistoryBytes(candidate, completedAt) > MAX_SESSION_HISTORY_BYTES
  )
    candidate.shift();
  if (!candidate.includes(turn)) throw new ProviderFailure('LIMIT_EXCEEDED');
  // The four per-session envelopes imply the aggregate bound. Do not mutate
  // any transcript until logical retirement and publication checks succeed.
  const publish = (): boolean => {
    const owns = () =>
      !host.disposed() &&
      host.revision() === revision &&
      host.engine() === engine &&
      host.generationPort() === port &&
      host.sessions.get(session) === entry &&
      entry.history === previous &&
      host.sourceRevision() === turn.sourceRevision;
    const compatiblePublication = (pref: ReturnType<RerankPort['config']> | undefined): boolean =>
      !(
        pref?.state !== 'configured' ||
        port?.scopeId() !== scope.rootId ||
        host.engine()?.status().generationId !== scope.generationId ||
        JSON.stringify([configDigest('generation', pref), scope.rootId]) !== turn.configuration ||
        host.selectedPolicy() !== policyPort ||
        host.historyRevision(scope, pref, policyPort) !== historyRevision
      );
    if (!owns()) return false;
    try {
      const pref = port?.config();
      if (!compatiblePublication(pref) || !owns()) {
        if (owns()) host.clearHistory(session);
        return false;
      }
    } catch {
      if (owns()) host.clearHistory(session);
      return false;
    }
    return host.sessions.commit(
      session,
      previous,
      candidate,
      policyPort,
      completedAt,
      MAX_HISTORY_BYTES,
      (history, lastUsed) => serializedHistoryBytes(history, lastUsed),
    );
  };
  return publish;
}
