import {
  captureBaselineInventory,
  sameContext,
  sameProof,
  type BaselineInventory,
  type BaselinePreview,
  type Entry,
  type LifecycleContext,
} from './lifecycle-contracts';

/** Validate a bounded local preview without installing or consuming authority.
 * The owner reads its current opened context only after inventory capture. */
export function planBaselinePreview<T extends object>(
  context: LifecycleContext,
  input: BaselineInventory<T>,
  now: number,
  ttlMs: number,
  exact: ReadonlyMap<string, Entry<T>>,
  legacy: Pick<ReadonlyMap<string, T | null>, 'has'>,
  allowEmpty: boolean,
  openedContext: () => LifecycleContext,
): BaselinePreview<T> | null {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(ttlMs) ||
    ttlMs <= 0 ||
    ttlMs > 300000 ||
    !Number.isSafeInteger(now + ttlMs)
  )
    return null;
  const candidates = captureBaselineInventory(context, input, exact, legacy, allowEmpty);
  if (!candidates) return null;
  return Object.freeze({
    context: openedContext(),
    startedAt: now,
    expiresAt: now + ttlMs,
    candidates,
  });
}

/** The caller consumes the exact pending preview before validation, and owns
 * the synchronous final installation. This plan has no map-write capability. */
export function confirmBaselinePlan<T extends object>(
  context: LifecycleContext,
  preview: BaselinePreview<T>,
  input: BaselineInventory<T>,
  now: number,
  exact: ReadonlyMap<string, Entry<T>>,
  legacy: Pick<ReadonlyMap<string, T | null>, 'has'>,
) {
  if (
    !sameContext(preview.context, context) ||
    !Number.isSafeInteger(now) ||
    now < preview.startedAt ||
    now >= preview.expiresAt
  )
    return null;
  const fresh = captureBaselineInventory(context, input, exact, legacy);
  return fresh &&
    fresh.length === preview.candidates.length &&
    fresh.every(
      (c, i) =>
        c.owner === preview.candidates[i]!.owner &&
        sameProof(c.proof, preview.candidates[i]!.proof),
    )
    ? fresh
    : null;
}
