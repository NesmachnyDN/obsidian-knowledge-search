import { ProviderFailure, type CallContext, type ProviderConfig } from '../ai/contracts';
import { bindActiveDeadline, remainingOperationMs, deadlineFailure } from '../ai/active-deadline';
import type { RerankAdmission } from '../ai/rerank-profile';
import type { GenerationCredentialAuthority } from '../ai/generation-credential';
import type {
  GenerationPolicyBinding,
  GenerationPolicyPort,
  RerankPolicyPort,
} from '../ai/generation-policy';
import type { RerankPort } from './controller';
import type {
  GenerationTransition,
  GenerationTransitionOwner,
} from './generation-transition-owner';
import type { ActiveEvidenceOperationOwner } from './active-evidence-operation-owner';
import type { GenerationState, RerankState } from './status';
import {
  dispatchConfirmedEvidence,
  type ConfirmedEvidenceRunners,
} from './confirmed-evidence-dispatch';
import type {
  EvidenceRole,
  RerankPreview,
  PendingEvidencePreview,
  ActiveEvidenceOperation,
  BoundGenerationCredential,
} from './optional-evidence-contracts';

type ConfirmationPort = Readonly<{
  admit(): void;
  prepared(): PendingEvidencePreview | undefined;
  currentPreview(): PendingEvidencePreview | undefined;
  transitions: Pick<GenerationTransitionOwner, 'claim' | 'release' | 'current'>;
  consume(): void;
  credential: Pick<GenerationCredentialAuthority, 'revoke' | 'secret'>;
  port(): RerankPort | undefined;
  policy(): GenerationPolicyPort | RerankPolicyPort | undefined;
  active: Pick<
    ActiveEvidenceOperationOwner<ActiveEvidenceOperation>,
    'current' | 'claim' | 'settles'
  >;
  current(
    approved: RerankPreview,
    pending: PendingEvidencePreview,
    credential: BoundGenerationCredential | undefined,
    port: RerankPort,
    policy: GenerationPolicyPort | RerankPolicyPort | undefined,
    transition: GenerationTransition | undefined,
    operation: ActiveEvidenceOperation | undefined,
  ): boolean;
  rerankAdmission(config: ProviderConfig, scope: string): RerankAdmission;
  admitOperation(approved: RerankPreview, abort: AbortController): void;
  publish(
    state: Omit<RerankState, 'hits'> & { hits: RerankState['hits'] | GenerationState['hits'] },
  ): void;
  emit(): void;
  evaluate(
    preview: RerankPreview,
    context: CallContext,
    credential: BoundGenerationCredential,
    current: () => boolean,
  ): Promise<GenerationPolicyBinding>;
  runners: ConfirmedEvidenceRunners;
  revisionCurrent(revision: number): boolean;
}>;
export async function confirmOptionalEvidence(
  role: EvidenceRole,
  preview: RerankPreview,
  classification: 'synthetic' | 'public',
  token: string | undefined,
  host: ConfirmationPort,
): Promise<void> {
  host.admit();
  const pending = requirePending(preview, host);
  const { preview: approved, credential } = pending;
  const transition = credential
    ? host.transitions.claim(credential.owner, role, credential.viewOwner)
    : undefined;
  host.consume();
  const retireCredential = (): void => {
    if (credential) {
      if (transition) host.transitions.release(transition);
      host.credential.revoke(credential.owner);
    }
  };
  try {
    const { port, policyPort, current, admission, context, deadlineUnixMs, operation } =
      claimConfirmedOperation(
        role,
        preview,
        classification,
        pending,
        approved,
        credential,
        transition,
        retireCredential,
        host,
      );
    host.publish({ phase: 'running', error: null, hits: [] });
    try {
      host.emit();
      if (!current()) throw new ProviderFailure('CANCELLED');
      const hits = await dispatchOperation(
        role,
        approved,
        classification,
        token,
        credential,
        port,
        policyPort,
        current,
        admission,
        context,
        deadlineUnixMs,
        host,
      );
      publishCompleted(role, approved, operation, credential, context, current, hits, host);
    } catch (error) {
      publishFailure(role, approved, operation, credential, context, error, host);
    } finally {
      host.active.settles(role, operation);
    }
  } finally {
    retireCredential();
  }
}

function requirePending(preview: RerankPreview, host: ConfirmationPort): PendingEvidencePreview {
  const prior = host.prepared();
  const pending = host.currentPreview();
  if (!pending)
    throw new ProviderFailure(
      prior?.preview.policy &&
        prior.preview.sequence === preview?.sequence &&
        prior.preview.revision === preview?.revision
        ? 'CANCELLED'
        : 'DISCLOSURE_DENIED',
    );
  return pending;
}
type PolicyPort = GenerationPolicyPort | RerankPolicyPort | undefined;

function validateConfirmation(
  role: EvidenceRole,
  preview: RerankPreview,
  classification: 'synthetic' | 'public',
  pending: PendingEvidencePreview,
  approved: RerankPreview,
  credential: BoundGenerationCredential | undefined,
  retireCredential: () => void,
  host: ConfirmationPort,
) {
  const port = host.port();
  if (
    !port ||
    host.active.current(role) ||
    !['synthetic', 'public'].includes(classification) ||
    (role === 'reranking' && classification !== 'synthetic') ||
    JSON.stringify(approved) !== JSON.stringify(preview)
  ) {
    retireCredential();
    host.emit();
    throw new ProviderFailure('DISCLOSURE_DENIED');
  }
  const policyPort = host.policy();
  if (
    !!approved.policy !== !!policyPort ||
    (approved.policy && (!credential || policyPort !== pending.policyPort))
  )
    throw new ProviderFailure('DISCLOSURE_DENIED');
  return { port, policyPort };
}

function claimConfirmedOperation(
  role: EvidenceRole,
  preview: RerankPreview,
  classification: 'synthetic' | 'public',
  pending: PendingEvidencePreview,
  approved: RerankPreview,
  credential: BoundGenerationCredential | undefined,
  transition: GenerationTransition | undefined,
  retireCredential: () => void,
  host: ConfirmationPort,
) {
  const { port, policyPort } = validateConfirmation(
    role,
    preview,
    classification,
    pending,
    approved,
    credential,
    retireCredential,
    host,
  );
  let operation: ActiveEvidenceOperation | undefined;
  const current = () =>
    host.current(approved, pending, credential, port, policyPort, transition, operation);
  if (!current()) {
    retireCredential();
    host.emit();
    throw new ProviderFailure('CANCELLED');
  }
  const admission =
    role === 'reranking' ? host.rerankAdmission(approved.config, approved.scopeId) : undefined;
  const abort = pending.policyAbort ?? new AbortController();
  const context =
    pending.policyContext ??
    bindActiveDeadline(
      { signal: abort.signal, deadlineUnixMs: Date.now() + approved.config.limits.timeoutMs },
      approved.config.limits.timeoutMs,
    );
  const { deadlineUnixMs } = context;
  if (credential && (host.transitions.current() !== transition || !current()))
    throw new ProviderFailure('CANCELLED');
  // Recheck local admission after effectful configuration/profile/credential
  // callbacks and before claiming the role slot. A prepared policy owner may
  // be transferred, never counted twice or substituted for a competing owner.
  host.admitOperation(approved, abort);
  operation = { abort, context, revision: approved.revision, credential };
  if (!host.active.claim(role, operation)) throw new ProviderFailure('CANCELLED');
  if (transition) host.transitions.release(transition);
  return { port, policyPort, current, admission, context, deadlineUnixMs, operation };
}

function dispatchOperation(
  role: EvidenceRole,
  approved: RerankPreview,
  classification: 'synthetic' | 'public',
  token: string | undefined,
  credential: BoundGenerationCredential | undefined,
  port: RerankPort,
  policyPort: PolicyPort,
  current: () => boolean,
  admission: RerankAdmission | undefined,
  context: CallContext,
  deadlineUnixMs: number,
  host: ConfirmationPort,
) {
  const policyCheck = policyPort
    ? () => host.evaluate(approved, context, credential!, current)
    : undefined;
  const capturedToken = credential
    ? host.credential.secret(credential.owner, credential.configuration, credential.stamp)
    : token!;
  return dispatchConfirmedEvidence({
    role,
    preview: approved,
    classification,
    token: capturedToken,
    context,
    deadlineUnixMs,
    verify: (hit) => port.verify(hit),
    current,
    policyCheck,
    admission,
    runners: host.runners,
  });
}

function publishCompleted(
  role: EvidenceRole,
  approved: RerankPreview,
  operation: ActiveEvidenceOperation,
  credential: BoundGenerationCredential | undefined,
  context: CallContext,
  current: () => boolean,
  hits: RerankState['hits'] | GenerationState['hits'],
  host: ConfirmationPort,
): void {
  if (host.revisionCurrent(approved.revision)) {
    const valid = current();
    remainingOperationMs(context);
    if (!valid) throw new ProviderFailure('CANCELLED');
    if (host.active.current(role) !== operation || !host.revisionCurrent(approved.revision)) return;
    // Retire the operation before notifying listeners: a reentrant cancel
    // now concerns a completed result, not a still-running deadline.
    host.active.settles(role, operation);
    if (credential) host.credential.revoke(credential.owner);
    host.publish({ phase: 'results', error: null, hits });
    host.emit();
  }
}

function publishFailure(
  role: EvidenceRole,
  approved: RerankPreview,
  operation: ActiveEvidenceOperation,
  credential: BoundGenerationCredential | undefined,
  context: CallContext,
  error: unknown,
  host: ConfirmationPort,
): void {
  const failure = deadlineFailure(context) ?? error;
  if (host.active.current(role) === operation && host.revisionCurrent(approved.revision)) {
    host.active.settles(role, operation);
    if (credential) host.credential.revoke(credential.owner);
    host.publish({
      phase: 'error',
      error: failure instanceof ProviderFailure ? failure.code : 'NOT_READY',
      hits: [],
    });
    host.emit();
  }
}
