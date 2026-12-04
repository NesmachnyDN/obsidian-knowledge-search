import { canonical } from '../advanced/protocol';
import { hash, type EvidenceHit } from '../standalone/contracts';
import type { SelectedCorpus, StandaloneEngine } from '../standalone/engine';
import type { CallContext } from './contracts';
import { configDigest } from './disclosure';
import { embeddingSpaceId } from './embedding-space';
import {
  INDEX_PURPOSE_TEXT,
  type ApiDenseIndexManager,
  type DenseIndexGrantInput,
  type DenseIndexResult,
} from './dense-index-manager';
import type { ApiDenseSearch, ApiRetrievalResult } from './dense-retrieval';
import type { GenerationPolicyBinding } from './generation-policy';
import type { EmbeddingApproval } from './embedding-evidence';
import type { DensePolicyAttemptOwner, PolicyAttempt } from './dense-policy-attempt';
import {
  denseHostFailure as fail,
  type Classification,
  type DensePreview,
  type DenseRequest,
} from './dense-host-contracts';

type ConsentInput = {
  approved: DensePreview;
  lease: SelectedCorpus;
  current: () => boolean;
  allowedPath: (path: string) => boolean;
  classification: Classification;
  policyOwner: DensePolicyAttemptOwner;
  policyAttempt?: PolicyAttempt;
};

/** Construct exact one-shot consent predicates before the host's storage await. */
export function createDenseConsent(input: ConsentInput) {
  const { approved, lease, current, allowedPath, classification, policyOwner, policyAttempt } =
    input;
  const { config, operation, scopeId, expiresUnixMs } = approved,
    space = operation.space;
  const exact = new Set(lease.evidence.map((hit) => canonical(hit)));
  const allowed = (hit: EvidenceHit): boolean =>
    current() && allowedPath(hit.sourceId) && exact.has(canonical(hit));
  const grant = (
    purpose: 'query' | 'document',
    query: string,
    evidence: readonly EvidenceHit[],
  ): EmbeddingApproval => {
    if (!current() || !evidence.every(allowed)) return fail('DISCLOSURE_DENIED');
    const notePolicyBinding = policyAttempt
      ? policyOwner.binding(policyAttempt, purpose, evidence)
      : undefined;
    if (policyAttempt && !notePolicyBinding) return fail('DISCLOSURE_DENIED');
    return {
      purpose,
      config,
      space,
      scopeId,
      query: { text: query, classification },
      candidates: evidence.map((hit) => ({
        hit,
        classification: policyAttempt ? 'unknown' : classification,
      })),
      grant: {
        version: 1,
        role: 'embedding',
        purpose,
        spaceId: embeddingSpaceId(config, space),
        configDigest: configDigest('embedding', config),
        scopeId,
        expiresUnixMs,
        queryDigest: hash(query),
        queryClassification: classification,
        sources: evidence.map((hit) => ({
          sourceId: hit.sourceId,
          sourceSha256: hit.sourceSha256,
          excerptDigest: hash(hit.originalExcerpt),
          classification: policyAttempt ? 'unknown' : classification,
        })),
        ...(notePolicyBinding ? { notePolicyBinding } : {}),
      },
    };
  };
  return { allowed, grant, config, operation, scopeId, expiresUnixMs, space };
}

type ConfirmationInput = Omit<ConsentInput, 'allowedPath' | 'classification' | 'approved'> &
  ReturnType<typeof createDenseConsent> & {
    engine: StandaloneEngine;
    indexer: ApiDenseIndexManager;
    searcher: ApiDenseSearch;
    exactToken: string;
    context: CallContext;
  };

type ConfirmationPolicy = {
  authorizePlan(inputs: readonly DenseIndexGrantInput[]): void;
  policyCheck(
    purpose: 'query' | 'document',
    query: string,
    evidence: readonly EvidenceHit[],
    approval: EmbeddingApproval,
  ): () => Promise<GenerationPolicyBinding>;
  publicationFence(fence: () => boolean): void;
};

function confirmationPolicy(
  owner: DensePolicyAttemptOwner,
  attempt: PolicyAttempt,
): ConfirmationPolicy {
  return {
    authorizePlan: (inputs) =>
      owner.authorizePlan(
        attempt,
        inputs.map((input) => input.evidence),
      ),
    policyCheck: (purpose, query, evidence, approval) => () =>
      owner.renew(attempt, purpose, query, evidence, approval.grant.notePolicyBinding),
    publicationFence: (fence) => owner.bindResultFence(attempt, fence),
  };
}

function dispatchRebuild(
  input: ConfirmationInput,
  operation: Extract<DenseRequest, { kind: 'rebuild' }>,
  policy?: ConfirmationPolicy,
): Promise<DenseIndexResult> {
  const { config, space, scopeId, current, allowed, grant, indexer, exactToken, context } = input;
  const authorize = (input: DenseIndexGrantInput): EmbeddingApproval => {
    if (
      input.scopeId !== scopeId ||
      input.query !== INDEX_PURPOSE_TEXT ||
      configDigest('embedding', input.config) !== configDigest('embedding', config) ||
      embeddingSpaceId(input.config, input.space) !== embeddingSpaceId(config, space)
    )
      return fail('DISCLOSURE_DENIED');
    return grant('document', input.query, input.evidence);
  };
  return indexer.rebuild({ paths: operation.paths, config, space }, exactToken, context, {
    current,
    allowed,
    authorize,
    ...(policy
      ? {
          authorizePlan: async (inputs) => {
            policy.authorizePlan(inputs);
            return inputs.map(authorize);
          },
          policyCheck: (approval) =>
            policy.policyCheck(
              'document',
              INDEX_PURPOSE_TEXT,
              approval.candidates.map((x) => x.hit),
              approval,
            ),
          publicationFence: policy.publicationFence,
        }
      : {}),
  });
}

function dispatchSearch(
  input: ConfirmationInput,
  operation: Extract<DenseRequest, { kind: 'search' }>,
  policy?: ConfirmationPolicy,
): Promise<ApiRetrievalResult> {
  const { lease, current, allowed, grant, engine, searcher, exactToken, context } = input;
  return searcher.run(
    {
      request: operation.request,
      lexicalGenerationId: lease.lexicalGenerationId,
      evidence: lease.evidence,
      approval: grant('query', operation.request.query, []),
    },
    exactToken,
    context,
    {
      current,
      allowed,
      lexical: (req) => engine.search(req),
      metadataPaths: lease.metadataPaths,
      ...(policy
        ? {
            policyCheck: (approval) =>
              policy.policyCheck('query', operation.request.query, [], approval),
            publicationFence: policy.publicationFence,
          }
        : {}),
    },
  );
}

/** Dispatch to the original index/search engines only. Storage, reservation,
 * attempt result publication and release stay in their respective owners. */
export function dispatchConfirmedDense(
  input: ConfirmationInput,
): Promise<DenseIndexResult | ApiRetrievalResult> {
  const { operation, policyAttempt, policyOwner } = input;
  const policy = policyAttempt ? confirmationPolicy(policyOwner, policyAttempt) : undefined;
  return operation.kind === 'rebuild'
    ? dispatchRebuild(input, operation, policy)
    : dispatchSearch(input, operation, policy);
}
