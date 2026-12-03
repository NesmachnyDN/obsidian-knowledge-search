import assert from 'node:assert/strict';
import { bindActiveDeadline } from '../../plugin/src/ai/active-deadline';

export type ActiveEvidenceProbeRole = 'generation' | 'reranking';

export type ActiveEvidenceProbeOperation = Readonly<{
  abort: AbortController;
  context?: unknown;
  revision?: number;
}>;

type ActiveEvidenceProbeOwner = Readonly<{
  claim(role: ActiveEvidenceProbeRole, operation: ActiveEvidenceProbeOperation): boolean;
  current(role: ActiveEvidenceProbeRole): ActiveEvidenceProbeOperation | undefined;
}>;

/** Test-only access to the exact operation owner; never a writable bag alias. */
export function activeEvidenceOperationProbe(controller: unknown): ActiveEvidenceProbeOwner {
  return (controller as { activeEvidence: ActiveEvidenceProbeOwner }).activeEvidence;
}

export function claimActiveEvidenceOperation(
  controller: unknown,
  role: ActiveEvidenceProbeRole,
  abort: AbortController,
  context = bindActiveDeadline(
    { signal: abort.signal, deadlineUnixMs: Date.now() + 10_000 },
    10_000,
  ),
): void {
  const revision = (controller as { revision: number }).revision;
  assert.equal(
    activeEvidenceOperationProbe(controller).claim(role, {
      abort,
      context,
      revision,
    }),
    true,
  );
}
