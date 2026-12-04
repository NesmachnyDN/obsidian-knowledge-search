import type { EvidenceHit, SearchRequest } from '../standalone/contracts';
import {
  ProviderFailure,
  type EmbeddingSpace,
  type ProviderConfig,
  type ProviderPreference,
} from './contracts';
import type {
  GenerationCredentialAuthority,
  GenerationCredentialStamp,
} from './generation-credential';
import type {
  GenerationPolicyGate,
  GenerationPolicyBinding,
  ProcessingPolicyPort,
} from './generation-policy';

export type DenseRequest = { paths: readonly string[]; space: EmbeddingSpace } & (
  | { kind: 'rebuild' }
  | { kind: 'search'; request: SearchRequest & { requestedMode: 'dense' | 'hybrid' } }
);
export type DensePreview = {
  nonce: string;
  scopeId: string;
  lexicalGenerationId: string;
  expiresUnixMs: number;
  config: ProviderConfig;
  operation: DenseRequest;
  evidence: readonly EvidenceHit[];
  credentialStamp?: GenerationCredentialStamp;
  policyBindings?: readonly GenerationPolicyBinding[];
  policyClassification?: Classification;
};
export type MachineFence = { digest: string; expiresUnixMs: number };
export type Classification = 'synthetic' | 'public';
export type HostPort = {
  config(): ProviderPreference;
  enabled(): boolean;
  allowedPath(path: string): boolean;
  admitStorage(): Promise<void>;
};
export type DensePolicyPort = Readonly<{
  selected(): boolean;
  policy: ProcessingPolicyPort<'embedding'>;
  credentials: GenerationCredentialAuthority;
  gate: GenerationPolicyGate;
  admit(): boolean;
}>;
export const denseHostFailure = (code: ConstructorParameters<typeof ProviderFailure>[0]): never => {
  throw new ProviderFailure(code);
};
