import type { DescriptorLifecycleProof } from '../standalone/source-proof';
import type { BoundedVaultReader } from '../standalone/source';
import type { DurableLifecycleLedger } from './lifecycle-ledger';
import type { LedgerEntry } from './lifecycle-ledger-schema';
import {
  admitted,
  copyProof,
  objectIdentity,
  sameProof,
  sameLedgerAnchor,
  type Entry,
  type LifecycleRestoreHost,
} from './lifecycle-contracts';

type ProofRecord = Extract<LedgerEntry, { proof: DescriptorLifecycleProof }>;

/** Detached restart evidence, never a live epoch. Tracks native object aliases
 * across both observation passes, including ambiguous/denied entries.
 */
export class LifecycleRestoreProjection<T extends object> {
  readonly entries = new Map<string, Entry<T>>();
  private readonly owners = new Map<T, string>();

  bind(owner: T, path: string): boolean {
    const prior = this.owners.get(owner);
    if (prior !== undefined && prior !== path) {
      this.entries.set(prior, 'ambiguous');
      this.entries.set(path, 'ambiguous');
      return false;
    }
    this.owners.set(owner, path);
    return true;
  }

  observe(
    record: ProofRecord,
    first: T,
    second: T | null,
    observed: DescriptorLifecycleProof,
  ): void {
    const path = record.sourceId;
    if (
      !objectIdentity(second) ||
      !this.bind(second, path) ||
      first !== second ||
      !sameProof(record.proof, observed)
    ) {
      this.entries.set(path, 'ambiguous');
      return;
    }
    this.entries.set(
      path,
      Object.freeze({
        owner: first,
        state: record.state,
        proof: copyProof(record.proof),
        origin: record.origin,
        originVersionId: record.originVersionId,
      }),
    );
  }

  /** No asynchronous boundary: the caller still owns the final epoch fence
   * and the publication immediately after this last native-owner pass.
   */
  reauthenticate(
    records: readonly LedgerEntry[],
    host: LifecycleRestoreHost<T>,
    intact: () => boolean,
  ): boolean {
    for (const record of records) {
      if (!('proof' in record)) continue;
      if (!intact()) return false;
      const path = record.sourceId,
        owner = host.resolveNativeOwner(path),
        entry = this.entries.get(path);
      if (
        !objectIdentity(owner) ||
        !this.bind(owner, path) ||
        !admitted(entry) ||
        entry.owner !== owner
      )
        this.entries.set(path, 'ambiguous');
    }
    return true;
  }
}

/** Detached projection; no epoch mutation. Keep the final ledger/owner fence
 * with the tracker after the asynchronous candidate returns. */
export async function collectLifecycleRestoreCandidate<T extends object>(input: {
  ledger: DurableLifecycleLedger;
  reader: BoundedVaultReader;
  host: LifecycleRestoreHost<T>;
  rootId: string;
  current: () => boolean;
}) {
  const { ledger, reader, host, rootId, current } = input;
  if (!current()) return null;
  const loaded = await ledger.read();
  if (!loaded || loaded.snapshot.rootId !== rootId || !current()) return null;
  const draft = new LifecycleRestoreProjection<T>();
  const restored = draft.entries;
  for (const record of loaded.snapshot.entries) {
    if (!current()) return null;
    if (!('proof' in record)) {
      restored.set(record.sourceId, record.state);
      continue;
    }
    const path = record.sourceId,
      first = host.resolveNativeOwner(path);
    if (!objectIdentity(first) || !draft.bind(first, path)) {
      restored.set(path, 'ambiguous');
      continue;
    }
    let observed: DescriptorLifecycleProof;
    try {
      observed = await reader.readLifecycleProof(path);
    } catch {
      restored.set(path, 'ambiguous');
      continue;
    }
    if (!current()) return null;
    draft.observe(record, first, host.resolveNativeOwner(path), observed);
  }
  if (!current() || restored.size !== loaded.snapshot.entries.length) return null;
  // The backend verifies the current committed anchor on each read. The
  // trusted host serializes this whole operation with writes and close.
  const committed = await ledger.read();
  return { draft, loaded, committed };
}

type LoadedLifecycle = NonNullable<Awaited<ReturnType<DurableLifecycleLedger['read']>>>;

/** The owner reserves the one restore attempt before returning this exact
 * execution capability. It alone performs live installation and cleanup. */
export type LifecycleRestoreAuthority<T extends object> = Readonly<{
  rootId: string;
  intact: () => boolean;
  publish: (records: ReadonlyMap<string, Entry<T>>, loaded: LoadedLifecycle) => void;
  finish: (published: boolean) => void;
}>;

export async function executeLifecycleRestore<T extends object>(
  ledger: DurableLifecycleLedger,
  reader: BoundedVaultReader,
  host: LifecycleRestoreHost<T>,
  reserve: () => LifecycleRestoreAuthority<T> | null,
): Promise<boolean> {
  // Preserve the original pre-try reservation and async rejection boundary.
  const authority = reserve();
  if (!authority) return false;
  const { rootId, intact, publish, finish } = authority;
  const current = () => intact() && host.current() === true && intact();
  let published = false;
  try {
    const candidate = await collectLifecycleRestoreCandidate({
      ledger,
      reader,
      host,
      rootId,
      current,
    });
    if (!candidate) return false;
    const { draft, loaded, committed } = candidate;
    const restored = draft.entries;
    if (!committed || !sameLedgerAnchor(committed.anchor, loaded.anchor) || !current())
      return false;
    // Reauthenticate all native owners after the last await, including denied records.
    if (!draft.reauthenticate(loaded.snapshot.entries, host, intact)) return false;
    if (!current()) return false;
    // No callback to caller-owned code or await between the fence and installation.
    publish(restored, loaded);
    published = true;
    return true;
  } catch {
    return false;
  } finally {
    finish(published);
  }
}
