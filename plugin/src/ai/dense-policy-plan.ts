import { canonical } from '../advanced/protocol';
import { hash, type EvidenceHit } from '../standalone/contracts';
import type { SelectedCorpus } from '../standalone/engine';
import type { EmbeddingSpace, ProviderConfig } from './contracts';
import type { GenerationCredentialStamp } from './generation-credential';
import type {
  GenerationPolicyBinding,
  ProcessingPolicyInput,
  ProcessingPolicyPort,
} from './generation-policy';
import {
  embeddingPolicyPayload,
  resolveEmbeddingPolicyScope,
  type EmbeddingPolicyScope,
} from './embedding-policy';
import { INDEX_PURPOSE_TEXT, planDenseBatches } from './dense-index-manager';
import { embeddingSpaceId } from './embedding-space';
import {
  denseHostFailure as fail,
  type Classification,
  type DenseRequest,
} from './dense-host-contracts';
import { sameGenerationPolicy } from './generation-policy';

export type PolicyEntry = {
  input: ProcessingPolicyInput<'embedding'>;
  scope: EmbeddingPolicyScope;
  binding?: GenerationPolicyBinding;
};
type PolicyPlanIdentity = Readonly<{
  ownerId: string;
  stamp: GenerationCredentialStamp;
  classification: Classification;
}>;

export function densePolicyKey(
  purpose: 'query' | 'document',
  batch: readonly EvidenceHit[],
): string {
  return hash(canonical([purpose, batch]));
}
function planPolicy(
  lease: SelectedCorpus,
  config: ProviderConfig,
  space: EmbeddingSpace,
  purpose: 'query' | 'document',
  query: string,
  batch: readonly EvidenceHit[],
  attempt: PolicyPlanIdentity,
  expiresUnixMs: number,
): readonly [string, PolicyEntry] {
  const scope = resolveEmbeddingPolicyScope(lease, purpose, batch),
    sources = scope.sources,
    spaceId = embeddingSpaceId(config, space);
  const input: ProcessingPolicyInput<'embedding'> = {
    role: 'embedding',
    config,
    scopeId: scope.scopeId,
    ownerId: attempt.ownerId,
    hostId: attempt.stamp.hostId,
    credentialEpoch: attempt.stamp.epoch,
    deadlineUnixMs: expiresUnixMs,
    payloadDigest: embeddingPolicyPayload(purpose, spaceId, query, attempt.classification, sources),
    scopeBinding: scope.scopeBinding,
    scopeSources: scope.scopeSources,
    sources,
    embedding: { purpose, space, spaceId, query, queryClassification: attempt.classification },
  };
  return [densePolicyKey(purpose, batch), { input, scope }];
}
export function* planDensePolicyEntries(
  lease: SelectedCorpus,
  config: ProviderConfig,
  operation: DenseRequest,
  policyAttempt: PolicyPlanIdentity,
  expiresUnixMs: number,
): Iterable<readonly [string, PolicyEntry]> {
  const plans =
    operation.kind === 'rebuild' ? planDenseBatches(lease.evidence, config) : [[] as EvidenceHit[]];
  for (const batch of plans)
    yield planPolicy(
      lease,
      config,
      operation.space,
      operation.kind === 'rebuild' ? 'document' : 'query',
      operation.kind === 'rebuild' ? INDEX_PURPOSE_TEXT : operation.request.query,
      batch,
      policyAttempt,
      expiresUnixMs,
    );
}

/** Exact request equality precedes the existing source-scope currentness check. */
export function findDensePolicyScope(
  entries: Iterable<PolicyEntry>,
  input: ProcessingPolicyInput<'embedding'>,
): EmbeddingPolicyScope | null {
  for (const entry of entries)
    if (
      entry.input.scopeBinding === input.scopeBinding &&
      canonical(entry.input) === canonical(input) &&
      entry.scope.current()
    )
      return entry.scope;
  return null;
}

export function denseBindingsCurrent(
  entries: Iterable<PolicyEntry>,
  port: ProcessingPolicyPort<'embedding'>,
  live: () => boolean,
): boolean {
  for (const entry of entries)
    if (
      !entry.binding ||
      !entry.scope.current() ||
      !port.current(entry.input, entry.binding) ||
      !live()
    )
      return false;
  return true;
}

export function requireDensePolicyPlan(
  entries: ReadonlyMap<string, PolicyEntry>,
  batches: readonly (readonly EvidenceHit[])[],
): void {
  if (
    canonical(batches.map((evidence) => densePolicyKey('document', evidence))) !==
    canonical([...entries.keys()])
  )
    return fail('DISCLOSURE_DENIED');
}

export function requireDensePolicyRenewal(
  entries: ReadonlyMap<string, PolicyEntry>,
  purpose: 'query' | 'document',
  query: string,
  evidence: readonly EvidenceHit[],
  binding: GenerationPolicyBinding | undefined,
): PolicyEntry {
  if (binding === undefined) return fail('DISCLOSURE_DENIED');
  const entry = entries.get(densePolicyKey(purpose, evidence));
  if (
    !entry ||
    entry.input.embedding?.query !== query ||
    !sameGenerationPolicy(entry.binding, binding)
  )
    return fail('DISCLOSURE_DENIED');
  return entry;
}
