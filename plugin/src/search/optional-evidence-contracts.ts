import type { GenerationState, RerankState } from './status';
import type { CallContext, ProviderConfig, ProviderPreference } from '../ai/contracts';
import type { GenerationCredentialStamp } from '../ai/generation-credential';
import type {
  GenerationPolicyBinding,
  GenerationPolicyPort,
  RerankPolicyPort,
} from '../ai/generation-policy';
import type { EvidenceHit } from '../standalone/contracts';
import type { PreparedEvidenceRole } from './prepared-evidence-preview-owner';
export type EvidenceRole = PreparedEvidenceRole;
export type RerankPort = {
  config(): ProviderPreference;
  scopeId(): string | undefined;
  verify(hit: EvidenceHit): Promise<void>;
};
export const EVIDENCE_PREVIEW_TTL_MS = 300_000;
export type RerankPreview = {
  role: EvidenceRole;
  sequence: number;
  revision: number;
  expiresUnixMs: number;
  config: ProviderConfig;
  scopeId: string;
  query: string;
  hits: EvidenceHit[];
  runtimeProfileBinding?: string;
  runtimeProfileDigest?: string;
  credentialStamp?: GenerationCredentialStamp;
  policy?: GenerationPolicyBinding;
};
// Internal elapsed-time deadlines are never taken from the returned preview.
export type BoundGenerationCredential = {
  owner: object;
  viewOwner: object;
  configuration: string;
  stamp: GenerationCredentialStamp;
};
export type ActiveEvidenceOperation = {
  abort: AbortController;
  context: CallContext;
  revision: number;
  credential?: BoundGenerationCredential;
};
export type PendingEvidencePreview = {
  preview: RerankPreview;
  monotonicStartedMs: number;
  bootStartedSeconds: number;
  credential?: BoundGenerationCredential;
  policyContext?: CallContext;
  policyAbort?: AbortController;
  policyPort?: GenerationPolicyPort | RerankPolicyPort;
};

export type OptionalEvidenceState = Omit<RerankState, 'hits'> & {
  hits: RerankState['hits'] | GenerationState['hits'];
};
