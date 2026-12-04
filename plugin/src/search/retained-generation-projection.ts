import { ProviderFailure, type ProviderConfig, type CallContext } from '../ai/contracts';
import type { Classification } from '../ai/disclosure';
import type { GenerationCredentialStamp } from '../ai/generation-credential';
import { generationPolicyPayload, type GenerationPolicyInput } from '../ai/generation-policy';
import { hash, type EvidenceHit, type SearchResponse } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { CompletedChatTurn } from './retained-chat-contracts';
import type {
  RetainedChatClassificationDraft,
  RetainedChatGenerationPreview,
} from './retained-generation-lifecycle';

export function retainedInputBytes(
  question: string,
  hits: readonly EvidenceHit[],
  config: ProviderConfig,
): number {
  let size = 0;
  if (hits.length > config.limits.maxCandidates) throw new ProviderFailure('LIMIT_EXCEEDED');
  for (const text of [question, ...hits.map((h) => h.originalExcerpt)]) {
    if (!text.length || text.includes('\0') || Buffer.from(text, 'utf8').toString('utf8') !== text)
      throw new ProviderFailure('LIMIT_EXCEEDED');
    size += Buffer.byteLength(text);
    if (size > config.limits.maxInputBytes) throw new ProviderFailure('LIMIT_EXCEEDED');
  }
  return size;
}
export function retainedPolicyInput(
  preview: Pick<
    RetainedChatGenerationPreview,
    'config' | 'scopeId' | 'scopeDigest' | 'composedQuestion'
  >,
  scope: ScopeSnapshot,
  hits: readonly EvidenceHit[],
  stamp: GenerationCredentialStamp,
  context: CallContext,
): GenerationPolicyInput {
  if (scope.coverage.excluded > 0) throw new ProviderFailure('DISCLOSURE_DENIED');
  return {
    role: 'generation',
    config: preview.config,
    scopeId: preview.scopeId,
    scopeBinding: preview.scopeDigest,
    scopeSources: scope.sources,
    ownerId: stamp.hostId + ':' + stamp.epoch,
    hostId: stamp.hostId,
    credentialEpoch: stamp.epoch,
    deadlineUnixMs: context.deadlineUnixMs,
    payloadDigest: generationPolicyPayload(
      preview.composedQuestion.text,
      hits.map((hit) => ({
        sourceId: hit.sourceId,
        sourceSha256: hit.sourceSha256,
        text: hit.originalExcerpt,
      })),
    ),
    sources: hits.map((hit) => ({
      sourceId: hit.sourceId,
      sourceSha256: hit.sourceSha256,
      excerptDigest: hash(hit.originalExcerpt),
    })),
  };
}
export function retainedDraftView(
  nextSequence: () => number,
  question: string,
  response: SearchResponse,
  stamp: GenerationCredentialStamp,
  labels: Map<string, Classification>,
  prior: readonly Pick<CompletedChatTurn, 'id' | 'question' | 'questionDigest'>[] = [],
): RetainedChatClassificationDraft {
  const questionDigest = hash(question),
    questionId = `question:${questionDigest}`;
  const evidence = response.hits.map((hit, index) => {
    const locatorDigest = hash(JSON.stringify(hit.sourceLocators));
    const digest = hash(
      JSON.stringify([hit.sourceId, hit.sourceSha256, locatorDigest, hit.originalExcerpt]),
    );
    const id = `evidence:${index}:${digest}`;
    return Object.freeze({
      id,
      digest,
      sourceId: hit.sourceId,
      sourceSha256: hit.sourceSha256,
      locatorDigest,
      excerpt: hit.originalExcerpt,
      classification: labels.get(id) ?? 'unknown',
    });
  });
  const priorQuestions = prior.map((turn) =>
    Object.freeze({
      id: `prior:${turn.id}`,
      turnId: turn.id,
      digest: turn.questionDigest,
      text: turn.question,
      classification: labels.get(`prior:${turn.id}`) ?? 'unknown',
    }),
  );
  return Object.freeze({
    id: `chat-draft:${nextSequence()}`,
    credentialStamp: Object.freeze({ ...stamp }),
    question: Object.freeze({
      id: questionId,
      digest: questionDigest,
      text: question,
      classification: labels.get(questionId) ?? 'unknown',
    }),
    priorQuestions: Object.freeze(priorQuestions),
    evidence: Object.freeze(evidence),
  });
}
