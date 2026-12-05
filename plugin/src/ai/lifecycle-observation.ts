import type { BoundedVaultReader, DescriptorLifecycleProof } from '../standalone/source';
import type { DurableLifecycleLedger } from './lifecycle-ledger';
import type { LedgerAnchor, LedgerEntry } from './lifecycle-ledger-schema';
import { lifecycleReaderMatches } from './lifecycle-host-validation';
import {
  captureLifecycleObservationRequests,
  sameContext,
  type LifecycleContext,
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

/** Captured owner identity, not a second authority. Capture the revision
 * fence only after the caller's observation requests have been copied. */
export type CommittedObservationAuthority<T extends object> = Readonly<{
  capturedContext: LifecycleContext;
  expectedAnchor: LedgerAnchor;
  signal: AbortSignal;
  exact: ReadonlyMap<string, Entry<T>>;
  captureFence(): () => boolean;
}>;

function observationHostMatches<T extends object>(
  context: LifecycleContext,
  ledger: DurableLifecycleLedger,
  reader: BoundedVaultReader,
  host: LifecycleRestoreHost<T>,
  authority: CommittedObservationAuthority<T>,
): boolean {
  const { capturedContext, signal } = authority;
  return (
    lifecycleReaderMatches(ledger, reader, capturedContext) &&
    !!host &&
    host.signal === signal &&
    signal instanceof AbortSignal &&
    typeof host.current === 'function' &&
    typeof host.resolveNativeOwner === 'function' &&
    sameContext(context, capturedContext)
  );
}

function finalNativeOwnersCurrent<T extends object>(
  requests: readonly LifecycleObservationRequest[],
  exact: ReadonlyMap<string, Entry<T>>,
  host: LifecycleRestoreHost<T>,
  current: () => boolean,
): boolean {
  for (const request of requests) {
    const entry = exact.get(request.sourceId);
    if (!admitted(entry) || host.resolveNativeOwner(request.sourceId) !== entry.owner || !current())
      return false;
  }
  return true;
}

/** Read-only observation orchestration. The tracker captures the original
 * authority synchronously; the workflow rechecks it after every final effect. */
export async function executeCommittedLifecycleObservation<T extends object>(
  context: LifecycleContext,
  ledger: DurableLifecycleLedger,
  reader: BoundedVaultReader,
  host: LifecycleRestoreHost<T>,
  requests: readonly LifecycleObservationRequest[],
  capture: () => CommittedObservationAuthority<T> | null,
): Promise<readonly LifecycleObservation[] | null> {
  const authority = capture();
  if (!authority || !observationHostMatches(context, ledger, reader, host, authority)) return null;
  const copied = captureLifecycleObservationRequests(requests);
  if (!copied) return null;
  const { capturedContext, expectedAnchor, exact } = authority;
  const intact = authority.captureFence();
  const current = (): boolean => {
    if (!intact()) return false;
    try {
      return host.current() === true && intact();
    } catch {
      return false;
    }
  };
  try {
    const observed = await collectLifecycleObservationCandidate({
      ledger,
      reader,
      host,
      requests: copied,
      exact,
      expectedAnchor,
      rootId: capturedContext.rootId,
      current,
    });
    if (
      !observed ||
      !observed.anchor ||
      !sameLedgerAnchor(observed.anchor.anchor, expectedAnchor) ||
      !current()
    )
      return null;
    // The final anchor read is asynchronous. Re-resolve every native owner.
    if (!finalNativeOwnersCurrent(copied, exact, host, current)) return null;
    return intact() && ledger.committedAnchorCurrent(expectedAnchor) ? observed.final : null;
  } catch {
    return null;
  }
}
