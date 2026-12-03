import type { GeneratedEvidenceClaim } from '../ai/generation-evidence';
import type { GenerationPolicyBinding } from '../ai/generation-policy';
import type { RerankedHit } from '../ai/rerank-evidence';
import type { RerankAdmission } from '../ai/rerank-profile';
import { configDigest, type Classification, type DisclosureGrant } from '../ai/disclosure';
import type { CallContext, ProviderConfig } from '../ai/contracts';
import { hash, type EvidenceHit } from '../standalone/contracts';
import type { EvidenceApproval } from '../ai/verified-evidence';

export type ConfirmedEvidenceRole = 'reranking' | 'generation';

/** Immutable, already-admitted preview data. This carries no controller authority. */
export type ConfirmedEvidencePreview = Readonly<{
  config: ProviderConfig;
  scopeId: string;
  query: string;
  hits: readonly EvidenceHit[];
  policy?: GenerationPolicyBinding;
}>;

type VerificationPort = (hit: EvidenceHit) => Promise<void>;
type CurrentnessPort = () => boolean;
type PolicyPort = () => Promise<GenerationPolicyBinding>;

export type ConfirmedEvidenceRunners = Readonly<{
  reranking: Readonly<{
    run(
      approval: EvidenceApproval,
      token: string,
      context: CallContext,
      verify: VerificationPort,
      current: CurrentnessPort,
      admission?: RerankAdmission,
      policyCheck?: PolicyPort,
    ): Promise<readonly RerankedHit[]>;
  }>;
  generation: Readonly<{
    run(
      approval: EvidenceApproval,
      token: string,
      context: CallContext,
      verify: VerificationPort,
      current: CurrentnessPort,
      policyCheck?: PolicyPort,
    ): Promise<readonly GeneratedEvidenceClaim[]>;
  }>;
}>;

export type ConfirmedEvidenceDispatch = Readonly<{
  role: ConfirmedEvidenceRole;
  preview: ConfirmedEvidencePreview;
  classification: 'synthetic' | 'public';
  token: string;
  context: CallContext;
  deadlineUnixMs: number;
  verify: VerificationPort;
  current: CurrentnessPort;
  policyCheck?: PolicyPort;
  admission?: RerankAdmission;
  runners: ConfirmedEvidenceRunners;
}>;

/**
 * Builds the exact disclosure grant only after controller admission. The runner
 * gets verification/currentness callbacks unchanged, so it remains responsible
 * for checks around every provider-facing step; this function grants neither
 * source authority nor a replacement credential path.
 */
export function dispatchConfirmedEvidence(
  dispatch: ConfirmedEvidenceDispatch,
): Promise<readonly RerankedHit[] | readonly GeneratedEvidenceClaim[]> {
  const {
    role,
    preview,
    classification,
    token,
    context,
    deadlineUnixMs,
    verify,
    current,
    policyCheck,
    admission,
    runners,
  } = dispatch;
  const noteClassification: Classification = preview.policy ? 'unknown' : classification;
  const approvedEvidence = {
    config: preview.config,
    scopeId: preview.scopeId,
    query: { text: preview.query, classification },
    candidates: preview.hits.map((hit) => ({
      hit,
      classification: noteClassification,
    })),
  };
  const grant: DisclosureGrant = {
    version: 1,
    role,
    configDigest: configDigest(role, preview.config),
    ...(admission ? { runtimeProfileBinding: admission.bindingDigest } : {}),
    ...(preview.policy ? { notePolicyBinding: preview.policy } : {}),
    scopeId: preview.scopeId,
    expiresUnixMs: deadlineUnixMs,
    queryDigest: hash(preview.query),
    queryClassification: classification,
    sources: preview.hits.map((hit) => ({
      sourceId: hit.sourceId,
      sourceSha256: hit.sourceSha256,
      excerptDigest: hash(hit.originalExcerpt),
      classification: noteClassification,
    })),
  };
  const approval: EvidenceApproval = { ...approvedEvidence, grant };
  return role === 'reranking'
    ? runners.reranking.run(approval, token, context, verify, current, admission, policyCheck)
    : runners.generation.run(approval, token, context, verify, current, policyCheck);
}
