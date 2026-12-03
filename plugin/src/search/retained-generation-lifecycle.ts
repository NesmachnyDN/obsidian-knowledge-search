import type { ProviderConfig } from '../ai/contracts';
import type { Classification, DisclosureGrant } from '../ai/disclosure';
import { hash, type EvidenceHit } from '../standalone/contracts';
import type { GenerationCredentialStamp } from '../ai/generation-credential';
import type { GenerationPolicyBinding, GenerationPolicyPort } from '../ai/generation-policy';

/** Detached, host-facing consent data. It is never a grant or a capability. */
export type RetainedChatClassificationDraft = Readonly<{
  id: string;
  credentialStamp: GenerationCredentialStamp;
  question: Readonly<{
    id: string;
    digest: string;
    text: string;
    classification: Classification;
  }>;
  priorQuestions: readonly Readonly<{
    id: string;
    turnId: string;
    digest: string;
    text: string;
    classification: Classification;
  }>[];
  evidence: readonly Readonly<{
    id: string;
    digest: string;
    sourceId: string;
    sourceSha256: string;
    locatorDigest: string;
    excerpt: string;
    classification: Classification;
  }>[];
}>;

export type RetainedChatGenerationPreview = RetainedChatClassificationDraft &
  Readonly<{
    scopeDigest: string;
    scopeId: string;
    config: Readonly<ProviderConfig>;
    expiresUnixMs: number;
    inputBytes: number;
    composedQuestion: Readonly<{
      text: string;
      digest: string;
      classification: Classification;
    }>;
    policy?: GenerationPolicyBinding;
  }>;

export type RetainedDraft = {
  readonly view: RetainedChatClassificationDraft;
  readonly configuration: string;
  readonly stamp: GenerationCredentialStamp;
  readonly labels: Map<string, Classification>;
};
export type RetainedPreview = {
  readonly view: RetainedChatGenerationPreview;
  readonly draft: RetainedDraft;
  readonly policyPort?: GenerationPolicyPort;
  readonly historyRevision: string | null;
};

/** One retained turn owns draft, preview and one-shot consumption state. */
export class RetainedGenerationLifecycle {
  #draft?: RetainedDraft;
  #preview?: RetainedPreview;
  #busy = false;

  get draft(): RetainedDraft | undefined {
    return this.#draft;
  }
  get preview(): RetainedPreview | undefined {
    return this.#preview;
  }
  get busy(): boolean {
    return this.#busy;
  }

  replaceDraft(draft: RetainedDraft): void {
    this.#draft = draft;
    this.#preview = undefined;
  }
  replacePreview(preview: RetainedPreview): void {
    this.#preview = preview;
  }
  invalidatePreview(): void {
    this.#preview = undefined;
  }
  clear(): void {
    this.#draft = undefined;
    this.#preview = undefined;
  }
  start(): void {
    this.#busy = true;
  }
  finish(): void {
    this.#busy = false;
  }

  /** Clears consent synchronously, before any callback can reenter the turn. */
  consume(preview: RetainedChatGenerationPreview): RetainedPreview | undefined {
    const envelope = this.#preview;
    if (!envelope || envelope.view !== preview) return undefined;
    this.clear();
    this.start();
    return envelope;
  }
}

export function composeRetainedQuestion(draft: RetainedChatClassificationDraft): {
  text: string;
  digest: string;
  classification: Classification;
} {
  if (!draft.priorQuestions.length)
    return {
      text: draft.question.text,
      digest: hash(draft.question.text),
      classification: draft.question.classification,
    };
  const text = [
    ...draft.priorQuestions.map((item, index) => `Prior user question ${index + 1}:\n${item.text}`),
    `Current user question:\n${draft.question.text}`,
  ].join('\n\n');
  return {
    text,
    digest: hash(text),
    classification:
      draft.priorQuestions.some((item) => item.classification === 'public') ||
      draft.question.classification === 'public'
        ? 'public'
        : 'synthetic',
  };
}

export function retainedConstituents(preview: RetainedChatGenerationPreview) {
  return Object.freeze([
    ...preview.priorQuestions.map((item) =>
      Object.freeze({
        id: item.id,
        digest: item.digest,
        classification: item.classification,
      }),
    ),
    Object.freeze({
      id: preview.question.id,
      digest: preview.question.digest,
      classification: preview.question.classification,
    }),
  ]);
}

export function retainedDisclosureGrant(
  preview: RetainedChatGenerationPreview,
  query: RetainedChatGenerationPreview['composedQuestion'],
  binding: string,
  scopeId: string,
  expiresUnixMs: number,
  candidates: readonly {
    readonly hit: EvidenceHit;
    readonly classification: Classification;
  }[],
): DisclosureGrant & {
  readonly constituents: ReturnType<typeof retainedConstituents>;
} {
  const constituents = retainedConstituents(preview);
  return {
    version: 1,
    role: 'generation',
    configDigest: binding,
    scopeId,
    expiresUnixMs,
    queryDigest: hash(query.text),
    queryClassification: query.classification,
    ...(preview.policy ? { notePolicyBinding: preview.policy } : {}),
    sources: candidates.map(({ hit, classification }) => ({
      sourceId: hit.sourceId,
      sourceSha256: hit.sourceSha256,
      excerptDigest: hash(hit.originalExcerpt),
      classification,
    })),
    constituents,
  };
}
