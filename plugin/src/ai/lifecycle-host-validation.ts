import { BoundedVaultReader } from '../standalone/source';
import { DurableLifecycleLedger } from './lifecycle-ledger';
import type {
  LifecycleContext,
  LifecycleRestoreHost,
  InitialBaselineAdmissionHost,
} from './lifecycle-contracts';

/** Keep instance checks before reading root identity or caller-owned accessors. */
export function lifecycleReaderMatches(
  ledger: DurableLifecycleLedger,
  reader: BoundedVaultReader,
  context: Pick<LifecycleContext, 'rootId'>,
): boolean {
  return (
    ledger instanceof DurableLifecycleLedger &&
    reader instanceof BoundedVaultReader &&
    reader.rootId === context.rootId
  );
}

/** Baseline admission additionally needs a monotonic clock. Preserve the
 * order of property reads (including caller-owned accessors). */
export function lifecycleHostValid<T extends object>(
  host: LifecycleRestoreHost<T> & Partial<Pick<InitialBaselineAdmissionHost<T>, 'monotonicNow'>>,
  requireClock = false,
): boolean {
  return (
    !!host &&
    host.signal instanceof AbortSignal &&
    typeof host.current === 'function' &&
    (!requireClock || typeof host.monotonicNow === 'function') &&
    typeof host.resolveNativeOwner === 'function'
  );
}
