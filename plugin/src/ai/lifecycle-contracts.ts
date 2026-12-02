import { BOUNDS, isDigest, validPath } from '../standalone/contracts';
import type { DescriptorLifecycleProof } from '../standalone/source-proof';
import type { LiveTransitionDelta } from './lifecycle-ledger';
import type { LedgerAnchor, LedgerEntry } from './lifecycle-ledger-schema';

export type LifecycleState = 'existing' | 'verified-new' | 'unresolved';
export type LifecycleContext = Readonly<{
  rootId: string;
  scopeId: string;
  rulesRevision: string;
  host: object;
  session: object;
}>;
export type NativeLifecycleEvent = Readonly<{
  sequence: number;
  kind: 'create' | 'modify' | 'rename' | 'delete' | 'uncertain';
}>;
export type BaselineCandidate<T extends object> = Readonly<{
  owner: T;
  proof: DescriptorLifecycleProof;
}>;
export type BaselineInventory<T extends object> = Readonly<{
  complete: boolean;
  candidates: readonly BaselineCandidate<T>[];
}>;
export type BaselinePreview<T extends object> = Readonly<{
  context: LifecycleContext;
  startedAt: number;
  expiresAt: number;
  candidates: readonly BaselineCandidate<T>[];
}>;
export type Origin = 'native-create' | 'baseline';
export type Admitted<T extends object> = Readonly<{
  owner: T;
  state: Exclude<LifecycleState, 'unresolved'>;
  proof: DescriptorLifecycleProof;
  origin: Origin;
  originVersionId: string;
}>;
export type Entry<T extends object> = Admitted<T> | 'deleted' | 'ambiguous';
/**
 * Future host integration supplies these capabilities from its native event
 * authority. They are deliberately synchronous: an asynchronous lookup cannot
 * be treated as a stable native owner at the restore publication boundary.
 * This contract does not prove native-event authenticity or completeness.
 */
export type LifecycleRestoreHost<T extends object> = Readonly<{
  // One-shot host epoch signal: abort synchronously on ANY authority loss,
  // even a transient loss between asynchronous descriptor observations.
  signal: AbortSignal;
  current: () => boolean;
  resolveNativeOwner: (sourceId: string) => T | null;
}>;
export type LifecycleRestoreEvidence = Readonly<{
  baselineAdmitted: boolean;
  entries: readonly LedgerEntry[];
}>;
/** A caller may name only an exact expected original version, never its proof or owner. */
export type LifecycleObservationRequest = Readonly<{ sourceId: string; expectedSha256: string }>;
/** Point-in-time host-private evidence; it is neither a grant nor a cache. */
export type LifecycleObservation = Readonly<{
  sourceId: string;
  sha256: string;
  state: Exclude<LifecycleState, 'unresolved'>;
  origin: Origin;
  originVersionId: string;
  proof: DescriptorLifecycleProof;
}>;
/**
 * Native-only admission hooks.  They deliberately expose neither a grant nor
 * a classification decision: the tracker remains the sole lifecycle state
 * authority and the ledger remains durable evidence only.
 */
export type InitialBaselineAdmissionHost<T extends object> = Readonly<{
  signal: AbortSignal;
  current: () => boolean;
  monotonicNow: () => number;
  resolveNativeOwner: (sourceId: string) => T | null;
}>;
/** Durable publication and live admission are intentionally separate facts. */
export type InitialBaselineAdmissionOutcome =
  'admitted' | 'denied' | 'committed-not-live' | 'uncertain-publication';
/**
 * One already-authenticated native event.  Paths and the pinned native object
 * are routing/fence inputs only: descriptor proofs and successor inventories
 * are always read from the canonical reader by the tracker.
 */
export type LiveTransitionAdmission<T extends object> = Readonly<{
  event: NativeLifecycleEvent;
  owner: T;
  sourceId: string;
  destinationId?: string;
  current: () => boolean;
}>;
export type LiveTransitionAdmissionOutcome =
  'admitted' | 'denied' | 'committed-not-live' | 'uncertain-publication';

export function objectIdentity(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
export function validContext(c: LifecycleContext): boolean {
  return (
    !!c &&
    isDigest(c.rootId) &&
    isDigest(c.scopeId) &&
    isDigest(c.rulesRevision) &&
    objectIdentity(c.host) &&
    objectIdentity(c.session)
  );
}
export function sameContext(a: LifecycleContext, b: LifecycleContext): boolean {
  return (
    a.rootId === b.rootId &&
    a.scopeId === b.scopeId &&
    a.rulesRevision === b.rulesRevision &&
    a.host === b.host &&
    a.session === b.session
  );
}
export function validProof(p: DescriptorLifecycleProof, rootId: string): boolean {
  const v = p?.version;
  return (
    !!v &&
    v.rootId === rootId &&
    validPath(v.sourceId) &&
    isDigest(v.sha256) &&
    isDigest(v.versionId) &&
    isDigest(p.stableIdentity)
  );
}
export function copyProof(p: DescriptorLifecycleProof): DescriptorLifecycleProof {
  return Object.freeze({
    version: Object.freeze({
      rootId: p.version.rootId,
      sourceId: p.version.sourceId,
      sha256: p.version.sha256,
      versionId: p.version.versionId,
    }),
    stableIdentity: p.stableIdentity,
  });
}
export function sameProof(a: DescriptorLifecycleProof, b: DescriptorLifecycleProof): boolean {
  return (
    a.version.rootId === b.version.rootId &&
    a.version.sourceId === b.version.sourceId &&
    a.version.sha256 === b.version.sha256 &&
    a.version.versionId === b.version.versionId &&
    a.stableIdentity === b.stableIdentity
  );
}
export function sameLedgerEntry<T extends object>(
  entry: Entry<T> | undefined,
  record: LedgerEntry | undefined,
): boolean {
  if (entry === undefined || record === undefined) return false;
  if (entry === 'deleted' || entry === 'ambiguous')
    return entry === record.state && !('proof' in record);
  return (
    'proof' in record &&
    entry.state === record.state &&
    entry.origin === record.origin &&
    entry.originVersionId === record.originVersionId &&
    sameProof(entry.proof, record.proof)
  );
}
export function admitted<T extends object>(entry: Entry<T> | undefined): entry is Admitted<T> {
  return !!entry && typeof entry === 'object';
}

/** Snapshot once, bound before allocation, and reject malformed or unordered requests. */
export function captureLifecycleObservationRequests(
  input: unknown,
): readonly LifecycleObservationRequest[] | null {
  try {
    if (!Array.isArray(input)) return null;
    const length = input.length;
    if (!Number.isSafeInteger(length) || length < 1 || length > BOUNDS.sources) return null;
    const captured: LifecycleObservationRequest[] = [];
    let previous = '';
    for (let i = 0; i < length; i++) {
      const request = input[i];
      if (!request || typeof request !== 'object') return null;
      const sourceId = request.sourceId,
        expectedSha256 = request.expectedSha256;
      if (!validPath(sourceId) || !isDigest(expectedSha256) || sourceId <= previous) return null;
      previous = sourceId;
      captured.push(Object.freeze({ sourceId, expectedSha256 }));
    }
    return Object.freeze(captured);
  } catch {
    return null;
  }
}

export function sameLiveDelta(a: LiveTransitionDelta, b: LiveTransitionDelta): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'create' && b.kind === 'create')
    return (
      a.entry.sourceId === b.entry.sourceId &&
      'proof' in a.entry &&
      'proof' in b.entry &&
      sameProof(a.entry.proof, b.entry.proof)
    );
  if (a.kind === 'delete' && b.kind === 'delete') return sameProof(a.prior, b.prior);
  return (
    a.kind !== 'create' &&
    a.kind !== 'delete' &&
    b.kind !== 'create' &&
    b.kind !== 'delete' &&
    sameProof(a.prior, b.prior) &&
    sameProof(a.next, b.next)
  );
}

export function sameLedgerAnchor(a: LedgerAnchor, b: LedgerAnchor): boolean {
  return (
    a.schemaVersion === b.schemaVersion &&
    a.rootId === b.rootId &&
    a.epoch === b.epoch &&
    a.revision === b.revision &&
    a.snapshotSha256 === b.snapshotSha256
  );
}

function validInventoryEnvelope<T extends object>(
  input: BaselineInventory<T>,
  allowEmpty: boolean,
): boolean {
  return (
    !!input &&
    input.complete === true &&
    Array.isArray(input.candidates) &&
    (allowEmpty || input.candidates.length !== 0) &&
    !(input.candidates.length > BOUNDS.sources)
  );
}

/** Validate and copy the bounded preview inventory. Admission belongs to the tracker. */
export function captureBaselineInventory<T extends object>(
  context: LifecycleContext,
  input: BaselineInventory<T>,
  exact: ReadonlyMap<string, Entry<T>>,
  entries: Pick<ReadonlyMap<string, T | null>, 'has'>,
  allowEmpty = false,
): readonly BaselineCandidate<T>[] | null {
  if (!validInventoryEnvelope(input, allowEmpty)) return null;
  const paths = new Set<string>(),
    owners = new Set<T>(),
    out: BaselineCandidate<T>[] = [];
  for (const candidate of input.candidates) {
    if (
      !candidate ||
      !objectIdentity(candidate.owner) ||
      !validProof(candidate.proof, context.rootId)
    )
      return null;
    const path = candidate.proof.version.sourceId;
    if (paths.has(path) || owners.has(candidate.owner) || exact.has(path) || entries.has(path))
      return null;
    paths.add(path);
    owners.add(candidate.owner);
    out.push(Object.freeze({ owner: candidate.owner, proof: copyProof(candidate.proof) }));
  }
  if (exact.size + out.length > BOUNDS.sources) return null;
  return Object.freeze(
    out.sort((a, b) => (a.proof.version.sourceId < b.proof.version.sourceId ? -1 : 1)),
  );
}

export function baselineAdmissionEntry<T extends object>(
  candidate: BaselineCandidate<T>,
): Admitted<T> {
  return Object.freeze({
    owner: candidate.owner,
    state: 'existing',
    proof: candidate.proof,
    origin: 'baseline',
    originVersionId: candidate.proof.version.versionId,
  });
}

/** Immutable projection of already-held entries; never a source observation or grant. */
export function projectLifecycleEvidence<T extends object>(
  exact: ReadonlyMap<string, Entry<T>>,
  baselineAdmitted: boolean,
): LifecycleRestoreEvidence {
  const entries: LedgerEntry[] = [];
  for (const [sourceId, entry] of [...exact.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (entry === 'deleted' || entry === 'ambiguous')
      entries.push(Object.freeze({ sourceId, state: entry }));
    else
      entries.push(
        Object.freeze({
          sourceId,
          state: entry.state,
          origin: entry.origin,
          originVersionId: entry.originVersionId,
          proof: copyProof(entry.proof),
        }),
      );
  }
  return Object.freeze({ baselineAdmitted: baselineAdmitted, entries: Object.freeze(entries) });
}

export function sameLifecycleObservations(
  first: readonly LifecycleObservation[],
  final: readonly LifecycleObservation[],
): boolean {
  return (
    final.length === first.length &&
    first.every((value, index) => {
      const next = final[index]!;
      return (
        value.sourceId === next.sourceId &&
        value.sha256 === next.sha256 &&
        value.state === next.state &&
        value.origin === next.origin &&
        value.originVersionId === next.originVersionId &&
        sameProof(value.proof, next.proof)
      );
    })
  );
}
