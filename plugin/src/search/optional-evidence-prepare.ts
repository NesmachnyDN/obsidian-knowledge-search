import os from 'node:os';
import { ProviderFailure, type ProviderConfig } from '../ai/contracts';
import { configDigest } from '../ai/disclosure';
import { pilotConfig } from '../ai/loopback-rerank';
import type { RerankAdmission } from '../ai/rerank-profile';
import type { GenerationCredentialAuthority } from '../ai/generation-credential';
import type { SearchResponse } from '../standalone/contracts';
import type { RerankPort } from './controller';
import type {
  GenerationTransition,
  GenerationTransitionOwner,
} from './generation-transition-owner';
import {
  EVIDENCE_PREVIEW_TTL_MS,
  type EvidenceRole,
  type RerankPreview,
  type BoundGenerationCredential,
  type PendingEvidencePreview,
} from './optional-evidence-contracts';

type PreviewPreparationPort = Readonly<{
  transitions: Pick<GenerationTransitionOwner, 'claim' | 'current' | 'release'>;
  credential: Pick<GenerationCredentialAuthority, 'begin' | 'complete' | 'revoke'>;
  admit(role: EvidenceRole): void;
  clear(role: EvidenceRole): boolean;
  port(role: EvidenceRole): RerankPort | undefined;
  revokeProfile(): void;
  response(): SearchResponse | null;
  requireLexicalEvidence(
    role: EvidenceRole,
    scope: string | undefined,
    response: SearchResponse | null,
  ): void;
  query(): string;
  rerankAdmission(config: ProviderConfig, scope: string): RerankAdmission;
  revision(): number;
  sharedTransition(): boolean;
  viewCurrent(owner: object): boolean;
  nextSequence(): number;
  claim(role: EvidenceRole, pending: PendingEvidencePreview): void;
  schedule(role: EvidenceRole, pending: PendingEvidencePreview, delay: number): void;
  prepared(role: EvidenceRole): PendingEvidencePreview | undefined;
  disposed(): boolean;
  active(role: EvidenceRole): unknown;
  publishNotReady(code: 'NOT_READY'): void;
  emit(): void;
}>;

export function prepareOptionalEvidence(
  role: EvidenceRole,
  token: string | undefined,
  viewOwner: object,
  publish: boolean,
  host: PreviewPreparationPort,
): RerankPreview {
  host.admit(role);
  // Replacing consent is a single commit. In particular no observer can
  // prepare another preview between clearing the old timer and owning the new one.
  const transition =
    role === 'generation' || token !== undefined
      ? host.transitions.claim({}, role, viewOwner)
      : undefined;
  const revision = host.revision();
  const removed = host.clear(role);
  let changed = removed;
  try {
    const pending = preparePreviewCandidate(role, token, viewOwner, transition, revision, host);
    host.claim(role, pending);
    host.schedule(role, pending, EVIDENCE_PREVIEW_TTL_MS);
    changed = true;
    return structuredClone(pending.preview);
  } catch (error) {
    if (publishPreparationFailure(role, error, host)) changed = true;
    throw error;
  } finally {
    if (transition && host.transitions.release(transition)) {
      if (host.prepared(role)?.credential?.owner !== transition.owner)
        host.credential.revoke(transition.owner);
    }
    if (changed && publish) host.emit();
  }
}
function resolvePreviewInput(role: EvidenceRole, host: PreviewPreparationPort) {
  const port = host.port(role),
    pref = port?.config();
  if (role === 'reranking' && pref?.state !== 'configured') host.revokeProfile();
  if (!pref || pref.state === 'disabled') throw new ProviderFailure('DISABLED');
  if (pref.state !== 'configured') throw new ProviderFailure('CONFIG_INVALID');
  const config = pilotConfig(pref);
  const scopeId = port?.scopeId(),
    response = host.response();
  host.requireLexicalEvidence(role, scopeId, response);
  const exactScope = scopeId!,
    exactResponse = response!;
  if (
    exactResponse.hits.length > config.limits.maxCandidates ||
    Buffer.byteLength(host.query()) +
      exactResponse.hits.reduce((n, hit) => n + Buffer.byteLength(hit.originalExcerpt), 0) >
      config.limits.maxInputBytes
  )
    throw new ProviderFailure('LIMIT_EXCEEDED');
  return { port, config, exactScope, exactResponse };
}

function preparePreviewCandidate(
  role: EvidenceRole,
  token: string | undefined,
  viewOwner: object,
  transition: GenerationTransition | undefined,
  revision: number,
  host: PreviewPreparationPort,
): PendingEvidencePreview {
  const { port, config, exactScope, exactResponse } = resolvePreviewInput(role, host);
  const admission = role === 'reranking' ? host.rerankAdmission(config, exactScope) : undefined;
  const monotonicStartedMs = performance.now();
  const bootStartedSeconds = os.uptime();
  const expiresUnixMs = Date.now() + EVIDENCE_PREVIEW_TTL_MS;
  if (![monotonicStartedMs, bootStartedSeconds, expiresUnixMs].every(Number.isFinite))
    throw new ProviderFailure('NOT_READY');
  const credential = transition
    ? bindPreviewCredential(
        role,
        token,
        viewOwner,
        transition,
        revision,
        config,
        exactScope,
        port,
        host,
      )
    : undefined;
  const preview = structuredClone({
    role,
    sequence: host.nextSequence(),
    revision: host.revision(),
    expiresUnixMs,
    config,
    scopeId: exactScope,
    query: host.query(),
    hits: exactResponse.hits,
    ...(admission
      ? {
          runtimeProfileBinding: admission.bindingDigest,
          runtimeProfileDigest: admission.profileDigest,
        }
      : {}),
    ...(credential ? { credentialStamp: credential.stamp } : {}),
  });
  return { preview, monotonicStartedMs, bootStartedSeconds, credential };
}
function bindPreviewCredential(
  role: EvidenceRole,
  token: string | undefined,
  viewOwner: object,
  transition: GenerationTransition,
  revision: number,
  config: ProviderConfig,
  scopeId: string,
  port: RerankPort | undefined,
  host: Pick<
    PreviewPreparationPort,
    'transitions' | 'credential' | 'revision' | 'sharedTransition' | 'viewCurrent'
  >,
): BoundGenerationCredential {
  const configuration = configDigest(role, config);
  const nowScope = port?.scopeId(),
    now = port?.config();
  if (
    now?.state !== 'configured' ||
    configDigest(role, now) !== configuration ||
    nowScope !== scopeId ||
    host.transitions.current() !== transition ||
    host.revision() !== revision ||
    host.sharedTransition() ||
    !host.viewCurrent(viewOwner)
  )
    throw new ProviderFailure('CANCELLED');
  const attempt = host.credential.begin(transition.owner, configuration);
  return {
    owner: transition.owner,
    viewOwner,
    configuration,
    stamp: host.credential.complete(attempt, token),
  };
}

function publishPreparationFailure(
  role: EvidenceRole,
  error: unknown,
  host: PreviewPreparationPort,
): boolean {
  if (
    role === 'reranking' &&
    !host.disposed() &&
    !host.active('reranking') &&
    error instanceof ProviderFailure &&
    error.code === 'NOT_READY' &&
    host.port('reranking')?.config().state === 'configured'
  ) {
    host.publishNotReady(error.code);
    return true;
  }
  return false;
}
