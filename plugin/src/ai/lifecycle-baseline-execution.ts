import type { BoundedVaultReader } from '../standalone/source';
import { InitialBaselinePublicationError, type DurableLifecycleLedger } from './lifecycle-ledger';
import type { LedgerAnchor } from './lifecycle-ledger-schema';
import {
  copyProof,
  sameProof,
  type BaselinePreview,
  type InitialBaselineAdmissionHost,
  type InitialBaselineAdmissionOutcome,
} from './lifecycle-contracts';

type BaselineExecution<T extends object> = {
  ledger: DurableLifecycleLedger;
  reader: BoundedVaultReader;
  preview: BaselinePreview<T>;
  rootId: string;
  signal: AbortSignal;
  hostCurrent: InitialBaselineAdmissionHost<T>['current'];
  monotonicNow: InitialBaselineAdmissionHost<T>['monotonicNow'];
  resolveNativeOwner: InitialBaselineAdmissionHost<T>['resolveNativeOwner'];
  intact: () => boolean;
  publish: (anchor: LedgerAnchor) => void;
  finish: () => void;
};

/** Preserve the original monotonic deadline and native-owner observation order. */
function baselineGuard<T extends object>(input: BaselineExecution<T>) {
  const { reader, preview, rootId, signal, hostCurrent, monotonicNow, resolveNativeOwner, intact } =
    input;
  let lastNow = preview.startedAt;
  const current = (): boolean => {
    if (!intact()) return false;
    try {
      const now = monotonicNow();
      if (!Number.isFinite(now) || now < lastNow || now >= preview.expiresAt || !intact())
        return false;
      lastNow = now;
      return hostCurrent() === true && intact();
    } catch {
      return false;
    }
  };
  const ownersCurrent = (): boolean => {
    if (!current()) return false;
    for (const candidate of preview.candidates) {
      if (
        !intact() ||
        resolveNativeOwner(candidate.proof.version.sourceId) !== candidate.owner ||
        !intact()
      )
        return false;
    }
    return current();
  };
  const observe = async (): Promise<boolean> => {
    if (!current()) return false;
    const inventory = await reader.completeMarkdownInventory(signal);
    if (
      !current() ||
      inventory.rootId !== rootId ||
      inventory.sources.length !== preview.candidates.length
    )
      return false;
    if (
      !inventory.sources.every((proof, index) => sameProof(proof, preview.candidates[index]!.proof))
    )
      return false;
    return ownersCurrent();
  };
  const guard = { signal, revalidate: observe, current: ownersCurrent };
  return { guard, current, ownersCurrent, observe };
}

function initialEpochAvailable(
  empty: NonNullable<Awaited<ReturnType<DurableLifecycleLedger['read']>>>,
  rootId: string,
  current: () => boolean,
): boolean {
  return (
    current() &&
    empty.snapshot.rootId === rootId &&
    empty.snapshot.revision === 0 &&
    !empty.snapshot.baselineAdmitted &&
    empty.snapshot.entries.length === 0
  );
}

/** Run under the tracker's already-reserved admission. The synchronous publish
 * and finish capabilities are invoked in this workflow, with no await after
 * the final anchor/authority check or before reservation release. */
export async function executeInitialBaseline<T extends object>(
  input: BaselineExecution<T>,
): Promise<InitialBaselineAdmissionOutcome> {
  const { ledger, preview, rootId, intact, publish, finish } = input;
  const { guard, current, ownersCurrent, observe } = baselineGuard(input);
  let publicationInFlight = false,
    durableCommitted = false;
  try {
    if (!(await observe()) || !current()) return 'denied';
    let empty = await ledger.read();
    if (!current()) return 'denied';
    if (empty === null) {
      publicationInFlight = true;
      empty = await ledger.initializeEmptyEpochForInitialBaseline(guard);
      publicationInFlight = false;
    }
    if (!initialEpochAvailable(empty, rootId, current)) return 'denied';
    const entries = preview.candidates.map((candidate) =>
      Object.freeze({
        sourceId: candidate.proof.version.sourceId,
        state: 'existing' as const,
        origin: 'baseline' as const,
        originVersionId: candidate.proof.version.versionId,
        proof: copyProof(candidate.proof),
      }),
    );
    publicationInFlight = true;
    const committed = await ledger.commitInitialBaseline(
      empty.anchor.snapshotSha256,
      entries,
      guard,
    );
    publicationInFlight = false;
    durableCommitted = true;
    // The commit result does not confer live authority. Re-observe all
    // originals and owners; fence the exact ledger anchor before publication.
    if (
      !(await observe()) ||
      !ownersCurrent() ||
      !ledger.committedAnchorCurrent(committed.anchor) ||
      !intact()
    )
      return 'committed-not-live';
    publish(committed.anchor);
    return 'admitted';
  } catch (error) {
    if (durableCommitted) return 'committed-not-live';
    if (error instanceof InitialBaselinePublicationError) return error.outcome;
    return publicationInFlight ? 'uncertain-publication' : 'denied';
  } finally {
    finish();
  }
}
