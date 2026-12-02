import type { DescriptorLifecycleProof } from '../standalone/source-proof';
import type { LedgerEntry } from './lifecycle-ledger-schema';
import {
  admitted,
  copyProof,
  objectIdentity,
  sameProof,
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
