import type { DescriptorLifecycleProof } from '../standalone/source-proof';
import type { LiveTransitionDelta } from './lifecycle-ledger';
import type { LedgerEntry } from './lifecycle-ledger-schema';
import {
  admitted,
  copyProof,
  sameProof,
  type Admitted,
  type Entry,
  type LifecycleRestoreHost,
  type LiveTransitionAdmission,
} from './lifecycle-contracts';

type Proofs = ReadonlyMap<string, DescriptorLifecycleProof>;
type Projection<T extends object> = {
  delta: LiveTransitionDelta;
  records: Map<string, Entry<T>>;
};
type ProjectionInput<T extends object> = {
  proofs: Proofs;
  records: Map<string, Entry<T>>;
  input: LiveTransitionAdmission<T>;
  old: Admitted<T> | null;
  host: LifecycleRestoreHost<T>;
  current: () => boolean;
};

function projectCreate<T extends object>(draft: ProjectionInput<T>): LiveTransitionDelta | null {
  const { proofs, records, input, host, current } = draft;
  const next = proofs.get(input.sourceId);
  if (
    !next ||
    admitted(records.get(input.sourceId)) ||
    records.get(input.sourceId) === 'ambiguous' ||
    host.resolveNativeOwner(input.sourceId) !== input.owner ||
    !current()
  )
    return null;
  const entry: LedgerEntry = Object.freeze({
    sourceId: input.sourceId,
    state: 'verified-new',
    origin: 'native-create',
    originVersionId: next.version.versionId,
    proof: copyProof(next),
  });
  records.set(
    input.sourceId,
    Object.freeze({
      owner: input.owner,
      state: 'verified-new',
      proof: copyProof(next),
      origin: 'native-create',
      originVersionId: next.version.versionId,
    }),
  );
  return Object.freeze({ kind: 'create', entry });
}

function projectDelete<T extends object>(draft: ProjectionInput<T>): LiveTransitionDelta | null {
  const { proofs, records, input, old } = draft;
  if (proofs.has(input.sourceId) || !old) return null;
  records.set(input.sourceId, 'deleted');
  return Object.freeze({ kind: 'delete', prior: copyProof(old.proof) });
}

function projectSuccessor<T extends object>(draft: ProjectionInput<T>): LiveTransitionDelta | null {
  const { proofs, records, input, old, host } = draft;
  const kind = input.event.kind;
  if (kind !== 'modify' && kind !== 'rename') return null;
  const destination = kind === 'rename' ? input.destinationId! : input.sourceId;
  const next = proofs.get(destination);
  if (
    !old ||
    !next ||
    next.stableIdentity !== old.proof.stableIdentity ||
    next.version.versionId === old.proof.version.versionId ||
    (kind === 'rename' && records.get(destination) !== undefined)
  )
    return null;
  if (host.resolveNativeOwner(destination) !== input.owner) return null;
  if (kind === 'rename') records.set(input.sourceId, 'deleted');
  records.set(destination, Object.freeze({ ...old, proof: copyProof(next) }));
  return Object.freeze({
    kind,
    prior: copyProof(old.proof),
    next: copyProof(next),
  });
}

/** Construct a detached successor from an already observed complete inventory.
 * No durable commit, epoch mutation or independent admission is possible here.
 * The tracker's existing callbacks remain the authority for native ownership.
 */
export function projectLiveTransition<T extends object>(
  sources: readonly DescriptorLifecycleProof[],
  exact: ReadonlyMap<string, Entry<T>>,
  input: LiveTransitionAdmission<T>,
  old: Admitted<T> | null,
  host: LifecycleRestoreHost<T>,
  current: () => boolean,
  ownerBindings: (records: ReadonlyMap<string, Entry<T>>) => boolean,
): Projection<T> | null {
  const proofs = new Map(sources.map((proof) => [proof.version.sourceId, proof]));
  const records = new Map(exact);
  const draft = { proofs, records, input, old, host, current };
  const kind = input.event.kind;
  const delta =
    kind === 'create'
      ? projectCreate(draft)
      : kind === 'delete'
        ? projectDelete(draft)
        : projectSuccessor(draft);
  if (!delta) return null;
  const admittedRecords = new Map<string, Admitted<T>>();
  for (const [path, entry] of records) if (admitted(entry)) admittedRecords.set(path, entry);
  if (proofs.size !== admittedRecords.size || !ownerBindings(records)) return null;
  for (const [path, entry] of admittedRecords) {
    const proof = proofs.get(path);
    if (!proof || !sameProof(entry.proof, proof)) return null;
  }
  return current() ? { delta, records } : null;
}
