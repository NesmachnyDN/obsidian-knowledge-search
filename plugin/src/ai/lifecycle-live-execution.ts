import { validPath } from '../standalone/contracts';
import type { BoundedVaultReader } from '../standalone/source';
import {
  LiveTransitionPublicationError,
  type DurableLifecycleLedger,
  type LiveTransitionDelta,
} from './lifecycle-ledger';
import type { LedgerAnchor, LedgerEntry } from './lifecycle-ledger-schema';
import {
  admitted,
  objectIdentity,
  sameLedgerAnchor,
  sameLedgerEntry,
  sameLiveDelta,
  type Admitted,
  type Entry,
  type LifecycleContext,
  type LifecycleRestoreHost,
  type LiveTransitionAdmission,
  type LiveTransitionAdmissionOutcome,
} from './lifecycle-contracts';
import { projectLiveTransition } from './lifecycle-transition-projection';

export type LiveAdmissionAuthority = Readonly<{
  capturedContext: LifecycleContext;
  sequence: number;
  signal: AbortSignal;
  expectedAnchor: LedgerAnchor;
  intact: () => boolean;
  contextCurrent: (context: LifecycleContext) => boolean;
}>;

type LiveExecution<T extends object> = {
  context: LifecycleContext;
  ledger: DurableLifecycleLedger;
  reader: BoundedVaultReader;
  host: LifecycleRestoreHost<T>;
  input: LiveTransitionAdmission<T>;
  exact: ReadonlyMap<string, Entry<T>>;
  capture: () => LiveAdmissionAuthority | null;
  publish: (records: ReadonlyMap<string, Entry<T>>, sequence: number, anchor: LedgerAnchor) => void;
  finish: (published: boolean) => void;
};

/** Snapshot caller-owned accessors only after the tracker reserves admission
 * and captures its original authority. Preserve the order of field reads. */
function captureLiveInput<T extends object>(
  context: LifecycleContext,
  input: LiveTransitionAdmission<T>,
  host: LifecycleRestoreHost<T>,
) {
  const suppliedContext = Object.freeze({
    rootId: context.rootId,
    scopeId: context.scopeId,
    rulesRevision: context.rulesRevision,
    host: context.host,
    session: context.session,
  });
  const suppliedEvent = input?.event;
  if (!suppliedEvent || !host) return null;
  const event = Object.freeze({ kind: suppliedEvent.kind, sequence: suppliedEvent.sequence });
  const capturedInput = Object.freeze({
    event,
    owner: input.owner,
    sourceId: input.sourceId,
    destinationId: input.destinationId,
    current: input.current,
  });
  const capturedHost = Object.freeze({
    signal: host.signal,
    current: host.current,
    resolveNativeOwner: host.resolveNativeOwner,
  });
  return { suppliedContext, event, input: capturedInput, host: capturedHost };
}

function validLiveEvent<T extends object>(
  input: LiveTransitionAdmission<T>,
  sequence: number,
): boolean {
  const { event } = input;
  return (
    objectIdentity(input.owner) &&
    typeof input.current === 'function' &&
    Number.isSafeInteger(event.sequence) &&
    event.sequence === sequence + 1 &&
    ['create', 'modify', 'rename', 'delete'].includes(event.kind) &&
    validPath(input.sourceId) &&
    (event.kind === 'rename'
      ? validPath(input.destinationId ?? '') && input.destinationId !== input.sourceId
      : input.destinationId === undefined)
  );
}

function liveOwnerBindings<T extends object>(
  records: ReadonlyMap<string, Entry<T>>,
  host: LifecycleRestoreHost<T>,
  current: () => boolean,
): boolean {
  if (!current()) return false;
  const seen = new Set<T>();
  for (const [path, entry] of records) {
    if (!admitted(entry)) {
      if (entry !== 'deleted' || host.resolveNativeOwner(path) !== null || !current()) return false;
      continue;
    }
    if (seen.has(entry.owner) || host.resolveNativeOwner(path) !== entry.owner || !current())
      return false;
    seen.add(entry.owner);
  }
  return current();
}

type LoadedLedger = Awaited<ReturnType<DurableLifecycleLedger['read']>>;
function liveSnapshotMatches<T extends object>(
  loaded: LoadedLedger,
  anchor: LedgerAnchor,
  rootId: string,
  exact: ReadonlyMap<string, Entry<T>>,
  current: () => boolean,
): loaded is NonNullable<LoadedLedger> {
  return (
    !!loaded &&
    sameLedgerAnchor(loaded.anchor, anchor) &&
    loaded.snapshot.baselineAdmitted &&
    loaded.snapshot.rootId === rootId &&
    current() &&
    loaded.snapshot.entries.length === exact.size &&
    loaded.snapshot.entries.every((record) => sameLedgerEntry(exact.get(record.sourceId), record))
  );
}

function livePriorMatches<T extends object>(
  old: Admitted<T> | null,
  entries: readonly LedgerEntry[],
  exact: ReadonlyMap<string, Entry<T>>,
  input: LiveTransitionAdmission<T>,
  host: LifecycleRestoreHost<T>,
  current: () => boolean,
): boolean {
  if (input.event.kind === 'create')
    return (
      !old &&
      exact.get(input.sourceId) !== 'ambiguous' &&
      host.resolveNativeOwner(input.sourceId) === input.owner &&
      current()
    );
  return (
    !!old &&
    old.owner === input.owner &&
    sameLedgerEntry(
      old,
      entries.find((record) => record.sourceId === input.sourceId),
    )
  );
}

function liveCaptureCurrent<T extends object>(
  authority: LiveAdmissionAuthority,
  captured: NonNullable<ReturnType<typeof captureLiveInput<T>>>,
  reader: BoundedVaultReader,
): boolean {
  const { suppliedContext, input, host } = captured;
  return (
    authority.contextCurrent(suppliedContext) &&
    reader.rootId === authority.capturedContext.rootId &&
    host.signal === authority.signal &&
    authority.signal instanceof AbortSignal &&
    typeof host.current === 'function' &&
    typeof host.resolveNativeOwner === 'function' &&
    validLiveEvent(input, authority.sequence) &&
    authority.intact()
  );
}

function noAmbiguousEntries<T extends object>(exact: ReadonlyMap<string, Entry<T>>): boolean {
  for (const entry of exact.values()) if (entry === 'ambiguous') return false;
  return true;
}

type LiveProjection<T extends object> = {
  delta: LiveTransitionDelta;
  records: Map<string, Entry<T>>;
};

function finalLiveProjectionCurrent<T extends object>(
  final: LiveProjection<T> | null,
  first: LiveProjection<T>,
  ownerBindings: (records: ReadonlyMap<string, Entry<T>>) => boolean,
  ledger: DurableLifecycleLedger,
  anchor: LedgerAnchor,
  intact: () => boolean,
): final is LiveProjection<T> {
  return (
    !!final &&
    sameLiveDelta(final.delta, first.delta) &&
    ownerBindings(final.records) &&
    ledger.committedAnchorCurrent(anchor) &&
    intact()
  );
}

/** The sole live-transition reservation remains in the tracker. This workflow
 * executes the existing ledger CAS and invokes exact synchronous publication
 * and finalization capabilities before resolving its promise. */
export async function executeLiveTransition<T extends object>(
  execution: LiveExecution<T>,
): Promise<LiveTransitionAdmissionOutcome> {
  const { context, ledger, reader, exact, capture, publish, finish } = execution;
  let durableCommitted = false,
    published = false;
  try {
    const authority = capture();
    if (!authority) return 'denied';
    const { capturedContext, signal, expectedAnchor, intact } = authority;
    const captured = captureLiveInput(context, execution.input, execution.host);
    if (!captured) return 'denied';
    const { event, input, host } = captured;
    if (!liveCaptureCurrent(authority, captured, reader)) return 'denied';
    const current = (): boolean => {
      if (!intact()) return false;
      try {
        return host.current() === true && intact() && input.current() === true && intact();
      } catch {
        return false;
      }
    };
    const ownerBindings = (records: ReadonlyMap<string, Entry<T>>): boolean =>
      liveOwnerBindings(records, host, current);
    if (!noAmbiguousEntries(exact) || !current()) return 'denied';
    const loaded = await ledger.read();
    if (!liveSnapshotMatches(loaded, expectedAnchor, capturedContext.rootId, exact, current))
      return 'denied';
    const value = exact.get(input.sourceId);
    const old = admitted(value) ? value : null;
    if (!livePriorMatches(old, loaded.snapshot.entries, exact, input, host, current))
      return 'denied';
    const observe = async (): Promise<{
      delta: LiveTransitionDelta;
      records: Map<string, Entry<T>>;
    } | null> => {
      if (!current()) return null;
      const inventory = await reader.completeMarkdownInventory(signal);
      if (!current() || inventory.rootId !== capturedContext.rootId) return null;
      return projectLiveTransition(
        inventory.sources,
        exact,
        input,
        old,
        host,
        current,
        ownerBindings,
      );
    };
    const first = await observe();
    if (!first || !current()) return 'denied';
    const committed = await ledger.commitLiveTransition(loaded.anchor, first.delta, {
      signal,
      revalidate: async () => {
        const checked = await observe();
        return !!checked && sameLiveDelta(checked.delta, first.delta) && current();
      },
      current: () => ownerBindings(first.records),
    });
    durableCommitted = true;
    const final = await observe();
    if (!finalLiveProjectionCurrent(final, first, ownerBindings, ledger, committed.anchor, intact))
      return 'committed-not-live';
    // No callback or await after the final anchor and authority fence.
    publish(final.records, event.sequence, committed.anchor);
    published = true;
    return 'admitted';
  } catch (error) {
    if (durableCommitted) return 'committed-not-live';
    if (error instanceof LiveTransitionPublicationError) return error.outcome;
    return 'denied';
  } finally {
    finish(published);
  }
}
