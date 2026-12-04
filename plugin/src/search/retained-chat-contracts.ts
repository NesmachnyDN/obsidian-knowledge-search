import type { StandaloneEngine, ChatScopeLease } from '../standalone/engine';
import type { ScopeSelector, ScopeSnapshot } from '../standalone/chat-scope';
import type { SearchResponse } from '../standalone/contracts';
import type { GeneratedEvidenceClaim } from '../ai/generation-evidence';
import type { Classification } from '../ai/disclosure';
import type { ProviderFailure } from '../ai/contracts';
import type { ApiResult } from './controller-result';
import type { RetainedGenerationLifecycle } from './retained-generation-lifecycle';
import type { ScopedOperationLifecycle } from './scoped-retrieval-owner';

export type Engine = Pick<StandaloneEngine, 'search' | 'status' | 'cancel' | 'resume' | 'rebuild'> &
  Partial<
    Pick<
      StandaloneEngine,
      | 'captureChatScope'
      | 'captureLocalGraph'
      | 'sourceScopeCurrent'
      | 'sourceScopeSealCurrent'
      | 'verifyRelatedCard'
    >
  >;
export type ScopedRetrievalTurn = Readonly<{
  result: Promise<ApiResult<SearchResponse>>;
  cancel(): void;
}>;
/** Opaque host identities. They only select host-owned state; they never carry
 * a lease, grant, configuration, credential, or transport capability. */
export type RetainedChatSessionOwner = object;
export type RetainedChatTurnOwner = object;
export type RetainedScopedRetrievalTurn = Readonly<{
  owner: RetainedChatTurnOwner;
  result: Promise<ApiResult<SearchResponse>>;
}>;
export type RetainedScopedView = { scope: ScopeSnapshot; response: SearchResponse };
export const SCOPED_RETRIEVAL_TIMEOUT_MS = 30_000;
export const MAX_CHAT_SESSIONS = 4;
export const MAX_COMPLETED_TURNS = 12;
export const MAX_STORED_QUESTION_BYTES = 2048;
export const MAX_SESSION_HISTORY_BYTES = 64 * 1024;
export const MAX_HISTORY_BYTES = 256 * 1024;
export type ChatHistoryLineage = Readonly<{
  version: 1;
  use: 'local-only';
  selector: ScopeSelector;
  policyRevision: string | null;
  policyBindingDigest: string | null;
  payloadDigest: string;
  sourceDigest: string;
  questions: readonly Readonly<{ id: string; digest: string; classification: Classification }>[];
}>;
export type CompletedChatTurn = Readonly<{
  id: string;
  question: string;
  questionDigest: string;
  claims: readonly GeneratedEvidenceClaim[];
  scopeDigest: string;
  configuration: string;
  generationId: string;
  sourceRevision: number;
  completedAt: number;
  lineage: ChatHistoryLineage;
}>;
export type RetainedScopedTurn = {
  readonly session: RetainedChatSessionOwner;
  readonly owner: RetainedChatTurnOwner;
  lease?: ChatScopeLease;
  response?: SearchResponse;
  check?: () => void;
  finishRead?: (value: ApiResult<RetainedScopedView>) => void;
  rejectCredential?: (error: ProviderFailure) => void;
  rejectPreview?: (error: ProviderFailure) => void;
  configuration?: string;
  question?: string;
  readonly generation: RetainedGenerationLifecycle;
  priorIds?: readonly string[];
  prior?: readonly Pick<CompletedChatTurn, 'id' | 'question' | 'questionDigest'>[];
  credentialBound?: boolean;
};
export type ActiveScopedRetrieval = ScopedOperationLifecycle<
  ApiResult<SearchResponse>,
  RetainedScopedTurn
>;
