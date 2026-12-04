import type { BoundedVaultReader, DescriptorLifecycleProof } from '../standalone/source';
import type { DurableLifecycleLedger } from './lifecycle-ledger';
import type { LedgerAnchor, LedgerEntry } from './lifecycle-ledger-schema';
import {
  admitted,
  copyProof,
  objectIdentity,
  sameLedgerAnchor,
  sameLedgerEntry,
  sameLifecycleObservations,
  sameProof,
  type Entry,
  type Admitted,
  type LifecycleObservation,
  type LifecycleObservationRequest,
  type LifecycleRestoreHost,
} from './lifecycle-contracts';

type CommittedObservation = Awaited<ReturnType<DurableLifecycleLedger['read']>>;

function admittedSnapshot(
  loaded: CommittedObservation,
  expectedAnchor: LedgerAnchor,
  rootId: string,
): loaded is NonNullable<CommittedObservation> {
  return (
    !!loaded &&
    sameLedgerAnchor(loaded.anchor, expectedAnchor) &&
    loaded.snapshot.rootId === rootId &&
    loaded.snapshot.baselineAdmitted
  );
}

function admittedOriginal<T extends object>(
  entry: Entry<T> | undefined,
  record: LedgerEntry | undefined,
  expectedSha256: string,
): entry is Admitted<T> {
  return (
    admitted(entry) &&
    sameLedgerEntry(entry, record) &&
    entry.proof.version.sha256 === expectedSha256
  );
}

function originalStillCurrent<T extends object>(
  entry: Admitted<T>,
  proof: DescriptorLifecycleProof,
  request: LifecycleObservationRequest,
  first: T,
  host: LifecycleRestoreHost<T>,
  current: () => boolean,
): boolean {
  return (
    current() &&
    sameProof(entry.proof, proof) &&
    proof.version.sha256 === request.expectedSha256 &&
    host.resolveNativeOwner(request.sourceId) === first &&
    current()
  );
}

/** One complete read-only observation under the tracker's existing authority.
 * The caller still repeats the observation and checks the final ledger anchor
 * and native owners before publishing any result.
 */
export async function observeLifecycleEntries<T extends object>(input: {
  ledger: DurableLifecycleLedger;
  reader: BoundedVaultReader;
  host: LifecycleRestoreHost<T>;
  requests: readonly LifecycleObservationRequest[];
  exact: ReadonlyMap<string, Entry<T>>;
  expectedAnchor: LedgerAnchor;
  rootId: string;
  current: () => boolean;
}): Promise<readonly LifecycleObservation[] | null> {
  const { ledger, reader, host, requests, exact, expectedAnchor, rootId, current } = input;
  if (!current()) return null;
  const loaded = await ledger.read();
  if (!admittedSnapshot(loaded, expectedAnchor, rootId) || !current()) return null;
  const records = new Map(loaded.snapshot.entries.map((record) => [record.sourceId, record]));
  const observations: LifecycleObservation[] = [];
  for (const request of requests) {
    if (!current()) return null;
    const entry = exact.get(request.sourceId),
      record = records.get(request.sourceId);
    if (!admittedOriginal(entry, record, request.expectedSha256)) return null;
    const first = host.resolveNativeOwner(request.sourceId);
    if (!objectIdentity(first) || first !== entry.owner || !current()) return null;
    let proof: DescriptorLifecycleProof;
    try {
      proof = await reader.readLifecycleProof(request.sourceId);
    } catch {
      return null;
    }
    if (!originalStillCurrent(entry, proof, request, first, host, current)) return null;
    observations.push(
      Object.freeze({
        sourceId: request.sourceId,
        sha256: request.expectedSha256,
        state: entry.state,
        origin: entry.origin,
        originVersionId: entry.originVersionId,
        proof: copyProof(proof),
      }),
    );
  }
  return current() ? Object.freeze(observations) : null;
}

/** Candidate collection only. The tracker performs the final epoch and owner
 * fence after this asynchronous handoff, before returning evidence. */
export async function collectLifecycleObservationCandidate<T extends object>(
  input: Parameters<typeof observeLifecycleEntries<T>>[0],
): Promise<{
  final: readonly LifecycleObservation[];
  anchor: Awaited<ReturnType<DurableLifecycleLedger['read']>>;
} | null> {
  const first = await observeLifecycleEntries(input);
  if (!first || !input.current()) return null;
  const final = await observeLifecycleEntries(input);
  if (!final || !sameLifecycleObservations(first, final)) return null;
  const anchor = await input.ledger.read();
  return { final, anchor };
}
