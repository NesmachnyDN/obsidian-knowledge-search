import { collectLifecycleRestoreCandidate } from './lifecycle-restore-projection';
import { executeInitialBaseline } from './lifecycle-baseline-execution';
import { executeLiveTransition, type LiveAdmissionAuthority } from './lifecycle-live-execution';
import { collectLifecycleObservationCandidate } from './lifecycle-observation';
import { LegacyCreationEvidence } from './legacy-creation-evidence';
import { BOUNDS, isDigest, validPath } from '../standalone/contracts';
import { BoundedVaultReader, type DescriptorLifecycleProof } from '../standalone/source';
import { DurableLifecycleLedger } from './lifecycle-ledger';
import type { LedgerAnchor } from './lifecycle-ledger-schema';

import {
  objectIdentity,
  validContext,
  sameContext,
  validProof,
  copyProof,
  sameProof,
  admitted,
  sameLedgerAnchor,
  captureLifecycleObservationRequests,
  captureBaselineInventory,
  baselineAdmissionEntry,
  projectLifecycleEvidence,
  type LifecycleState,
  type LifecycleContext,
  type NativeLifecycleEvent,
  type BaselineInventory,
  type BaselinePreview,
  type LifecycleRestoreHost,
  type LifecycleRestoreEvidence,
  type LifecycleObservationRequest,
  type LifecycleObservation,
  type InitialBaselineAdmissionHost,
  type InitialBaselineAdmissionOutcome,
  type LiveTransitionAdmission,
  type LiveTransitionAdmissionOutcome,
  type Origin,
  type Admitted,
  type Entry,
} from './lifecycle-contracts';
export { captureLifecycleObservationRequests } from './lifecycle-contracts';
export type {
  LifecycleState,
  LifecycleContext,
  NativeLifecycleEvent,
  BaselineCandidate,
  BaselineInventory,
  BaselinePreview,
  LifecycleRestoreHost,
  LifecycleRestoreEvidence,
  LifecycleObservationRequest,
  LifecycleObservation,
  InitialBaselineAdmissionHost,
  InitialBaselineAdmissionOutcome,
  LiveTransitionAdmission,
  LiveTransitionAdmissionOutcome,
} from './lifecycle-contracts';

/**
 * One host-owned tracker. The accepted ephemeral pilot API remains unchanged.
 * Native startup can restore committed evidence; live exact transitions and
 * policy-use admission remain separate gates.
 * Only an admitted native host adapter may supply context, complete inventories,
 * event sequence/owner and fresh canonical descriptor proofs; note content and
 * arbitrary callers are not evidence. Durable epoch initialization and native admission are still separate gates.
 */
export class NewMaterialTracker<T extends object> {
  private readonly legacy = new LegacyCreationEvidence<T>(() => this.noteLegacyMutation());
  private readonly exact = new Map<string, Entry<T>>();
  private context?: LifecycleContext;
  private opened = false;
  private sealed = false;
  private eventSequence = 0;
  private baselineDone = false;
  private pending?: BaselinePreview<T>;
  private lifecycleRevision = 0;
  private restoreUsed = false;
  private restorePending = false;
  private admissionPending = false;
  private admissionSignalCleanup?: () => void;
  private legacyTouched = false;
  private durableEpoch = false;
  private durableAnchor?: LedgerAnchor;
  private durableSignal?: AbortSignal;
  private noteLegacyMutation(): boolean {
    this.legacyTouched = true;
    // The pilot path cannot supply exact-version transition evidence.
    if (this.restoreUsed || this.admissionPending || this.admissionSignalCleanup)
      this.sealLifecycle();
    return !this.durableEpoch;
  }
  created(path: string, owner: T): void {
    this.legacy.created(path, owner);
  }
  changed(path: string, owner: T): void {
    this.legacy.changed(path, owner);
  }
  renamed(oldPath: string, path: string, owner: T): void {
    this.legacy.renamed(oldPath, path, owner);
  }
  invalidate(path: string): void {
    this.legacy.invalidate(path);
  }
  state(path: string, owner: T): 'verified-new' | 'unresolved' {
    return this.durableEpoch ? 'unresolved' : this.legacy.state(path, owner);
  }
  clear(): void {
    this.legacy.clear();
    this.lifecycleRevision++;
    this.sealLifecycle();
  }
  /** Retire the exact epoch without changing the historical read-only pilot preview. */
  retireExactLifecycle(): void {
    this.lifecycleRevision++;
    this.sealLifecycle();
  }

  openLifecycle(context: LifecycleContext): boolean {
    if (this.opened || this.sealed || !validContext(context)) return false;
    this.opened = true;
    this.context = Object.freeze({ ...context });
    return true;
  }
  durableAuthorityActive(context: LifecycleContext): boolean {
    return (
      this.durableEpoch &&
      !!this.durableAnchor &&
      !!this.durableSignal &&
      !this.durableSignal.aborted &&
      !this.restorePending &&
      !this.admissionPending &&
      this.current(context)
    );
  }
  private current(context: LifecycleContext): boolean {
    return (
      !this.sealed && !!this.context && validContext(context) && sameContext(this.context, context)
    );
  }
  private sealLifecycle(): void {
    this.sealed = true;
    this.exact.clear();
    this.pending = undefined;
    this.durableAnchor = undefined;
    this.durableSignal = undefined;
    this.admissionSignalCleanup?.();
    this.admissionSignalCleanup = undefined;
  }
  private event(
    context: LifecycleContext,
    event: NativeLifecycleEvent,
    kind: NativeLifecycleEvent['kind'],
  ): boolean {
    if (this.durableEpoch || this.restorePending || this.admissionPending) {
      this.sealLifecycle();
      return false;
    }
    if (!this.current(context)) return false;
    this.lifecycleRevision++;
    this.pending = undefined;
    if (
      !event ||
      event.kind !== kind ||
      !Number.isSafeInteger(event.sequence) ||
      event.sequence !== this.eventSequence + 1
    ) {
      this.sealLifecycle();
      return false;
    }
    this.eventSequence = event.sequence;
    return true;
  }
  private store(path: string, entry: Entry<T>): boolean {
    if (this.exact.size >= BOUNDS.sources && !this.exact.has(path)) {
      this.sealLifecycle();
      return false;
    }
    this.exact.set(path, entry);
    return true;
  }
  private setAdmitted(
    owner: T,
    state: Admitted<T>['state'],
    proof: DescriptorLifecycleProof,
    origin: Origin = state === 'existing' ? 'baseline' : 'native-create',
    originVersionId = proof.version.versionId,
  ): boolean {
    return this.store(
      proof.version.sourceId,
      Object.freeze({ owner, state, proof: copyProof(proof), origin, originVersionId }),
    );
  }
  reviseRules(context: LifecycleContext, nextRevision: string): boolean {
    if (this.durableEpoch || this.restorePending || this.admissionPending) {
      this.sealLifecycle();
      return false;
    }
    if (!this.current(context) || !isDigest(nextRevision)) return false;
    this.lifecycleRevision++;
    this.pending = undefined;
    this.context = Object.freeze({ ...this.context!, rulesRevision: nextRevision });
    return true;
  }
  observeCreate(
    context: LifecycleContext,
    owner: T,
    event: NativeLifecycleEvent,
    proof: DescriptorLifecycleProof,
  ): LifecycleState {
    if (!this.event(context, event, 'create')) return 'unresolved';
    if (!objectIdentity(owner) || !validProof(proof, context.rootId)) {
      this.sealLifecycle();
      return 'unresolved';
    }
    const path = proof.version.sourceId,
      previous = this.exact.get(path);
    if ((previous !== undefined && previous !== 'deleted') || this.legacy.has(path)) {
      this.store(path, 'ambiguous');
      return 'unresolved';
    }
    return this.setAdmitted(owner, 'verified-new', proof, 'native-create', proof.version.versionId)
      ? 'verified-new'
      : 'unresolved';
  }
  advance(
    context: LifecycleContext,
    owner: T,
    event: NativeLifecycleEvent,
    prior: DescriptorLifecycleProof,
    next: DescriptorLifecycleProof,
  ): LifecycleState {
    const kind = event?.kind === 'rename' ? 'rename' : 'modify';
    if (!this.event(context, event, kind)) return 'unresolved';
    if (
      !objectIdentity(owner) ||
      !validProof(prior, context.rootId) ||
      !validProof(next, context.rootId)
    ) {
      this.sealLifecycle();
      return 'unresolved';
    }
    const from = prior.version.sourceId,
      to = next.version.sourceId,
      current = this.exact.get(from);
    const samePath = from === to;
    // Identity equality is required even for a same-byte replacement, not just
    // for changed content. A native event and exact admitted prior are separate.
    if (
      !admitted(current) ||
      current.owner !== owner ||
      !sameProof(current.proof, prior) ||
      prior.stableIdentity !== next.stableIdentity ||
      samePath !== (kind === 'modify') ||
      (!samePath && (this.exact.has(to) || this.legacy.has(to)))
    ) {
      this.store(from, 'ambiguous');
      if (!samePath && !this.sealed) this.store(to, 'ambiguous');
      return 'unresolved';
    }
    if (!samePath) this.store(from, 'deleted');
    return this.setAdmitted(owner, current.state, next, current.origin, current.originVersionId)
      ? current.state
      : 'unresolved';
  }
  retire(
    context: LifecycleContext,
    event: NativeLifecycleEvent,
    path: string,
    target: 'file' | 'folder',
  ): boolean {
    const kind = event?.kind === 'delete' ? 'delete' : 'uncertain';
    if (!this.event(context, event, kind)) return false;
    // Folder moves, malformed paths and other unbounded ambiguities are not
    // proven transitions. Retire the entire epoch rather than guess ownership.
    if (
      target !== 'file' ||
      !validPath(path) ||
      [...this.exact.keys()].some((key) => key.startsWith(path + '/'))
    ) {
      this.sealLifecycle();
      return false;
    }
    return this.store(path, kind === 'delete' ? 'deleted' : 'ambiguous');
  }
  lifecycleState(
    context: LifecycleContext,
    owner: T,
    proof: DescriptorLifecycleProof,
  ): LifecycleState {
    if (
      this.restorePending ||
      this.admissionPending ||
      !this.current(context) ||
      !validProof(proof, context.rootId)
    )
      return 'unresolved';
    const current = this.exact.get(proof.version.sourceId);
    return admitted(current) && current.owner === owner && sameProof(current.proof, proof)
      ? current.state
      : 'unresolved';
  }
  /**
   * Re-read a bounded set of already-admitted originals under the native
   * owner's exclusive operation. This intentionally does not install state,
   * advance an epoch, or make any future-use assertion.
   */
  async observeCommittedLifecycle(
    context: LifecycleContext,
    ledger: DurableLifecycleLedger,
    reader: BoundedVaultReader,
    host: LifecycleRestoreHost<T>,
    requests: readonly LifecycleObservationRequest[],
  ): Promise<readonly LifecycleObservation[] | null> {
    const capturedContext = this.context,
      expectedAnchor = this.durableAnchor,
      signal = this.durableSignal;
    if (
      !this.durableEpoch ||
      !capturedContext ||
      !expectedAnchor ||
      !signal ||
      this.restorePending ||
      this.admissionPending ||
      !this.baselineDone ||
      !(ledger instanceof DurableLifecycleLedger) ||
      !(reader instanceof BoundedVaultReader) ||
      reader.rootId !== capturedContext.rootId ||
      !host ||
      host.signal !== signal ||
      !(signal instanceof AbortSignal) ||
      typeof host.current !== 'function' ||
      typeof host.resolveNativeOwner !== 'function' ||
      !sameContext(context, capturedContext)
    )
      return null;
    const copied = captureLifecycleObservationRequests(requests);
    if (!copied) return null;
    const revision = this.lifecycleRevision;
    const intact = () =>
      this.durableEpoch &&
      !this.restorePending &&
      !this.admissionPending &&
      !signal.aborted &&
      this.current(capturedContext) &&
      this.lifecycleRevision === revision &&
      this.durableAnchor === expectedAnchor &&
      this.durableSignal === signal &&
      !this.legacyTouched &&
      this.legacy.pristine() &&
      ledger.rootAvailable(capturedContext.rootId);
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
        exact: this.exact,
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
      // The anchor read is asynchronous, so resolve every native owner once
      // more before publishing the point-in-time result.
      for (const request of copied) {
        const entry = this.exact.get(request.sourceId);
        if (
          !admitted(entry) ||
          host.resolveNativeOwner(request.sourceId) !== entry.owner ||
          !current()
        )
          return null;
      }
      return intact() && ledger.committedAnchorCurrent(expectedAnchor) ? observed.final : null;
    } catch {
      return null;
    }
  }
  /** Readiness is not a classification or permission; no startup initialization. */
  initialBaselineAvailable(context: LifecycleContext): boolean {
    return (
      this.current(context) &&
      !this.restorePending &&
      !this.restoreUsed &&
      !this.admissionPending &&
      !this.pending &&
      !this.baselineDone &&
      this.lifecycleRevision === 0 &&
      this.eventSequence === 0 &&
      !this.legacyTouched &&
      this.legacy.pristine() &&
      this.exact.size === 0
    );
  }
  previewDurableInitialBaseline(
    context: LifecycleContext,
    input: BaselineInventory<T>,
    now: number,
    ttlMs: number,
  ): BaselinePreview<T> | null {
    if (!this.initialBaselineAvailable(context)) {
      this.sealLifecycle();
      return null;
    }
    return this.makeBaselinePreview(context, input, now, ttlMs, true);
  }
  previewInitialBaseline(
    context: LifecycleContext,
    input: BaselineInventory<T>,
    now: number,
    ttlMs: number,
  ): BaselinePreview<T> | null {
    return this.makeBaselinePreview(context, input, now, ttlMs, false);
  }
  private makeBaselinePreview(
    context: LifecycleContext,
    input: BaselineInventory<T>,
    now: number,
    ttlMs: number,
    allowEmpty: boolean,
  ): BaselinePreview<T> | null {
    if (this.admissionPending) {
      this.sealLifecycle();
      return null;
    }
    if (this.durableEpoch || this.restorePending || !this.current(context) || this.baselineDone)
      return null;
    this.pending = undefined;
    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs <= 0 ||
      ttlMs > 300000 ||
      !Number.isSafeInteger(now + ttlMs)
    )
      return null;
    const candidates = captureBaselineInventory(
      context,
      input,
      this.exact,
      this.legacy,
      allowEmpty,
    );
    if (!candidates) return null;
    const preview = Object.freeze({
      context: this.context!,
      startedAt: now,
      expiresAt: now + ttlMs,
      candidates,
    });
    this.lifecycleRevision++;
    this.pending = preview;
    return preview;
  }
  confirmInitialBaseline(
    context: LifecycleContext,
    preview: BaselinePreview<T>,
    input: BaselineInventory<T>,
    now: number,
  ): boolean {
    if (this.admissionPending) {
      this.sealLifecycle();
      return false;
    }
    // Capability identity is instance-local and cannot be replayed by copying
    // serialized data. Every matching confirmation consumes it, even denial.
    if (this.durableEpoch || !preview || preview !== this.pending) return false;
    this.pending = undefined;
    if (
      !this.current(context) ||
      this.baselineDone ||
      !sameContext(preview.context, context) ||
      !Number.isSafeInteger(now) ||
      now < preview.startedAt ||
      now >= preview.expiresAt
    )
      return false;
    const fresh = captureBaselineInventory(context, input, this.exact, this.legacy);
    if (
      !fresh ||
      fresh.length !== preview.candidates.length ||
      !fresh.every(
        (c, i) =>
          c.owner === preview.candidates[i]!.owner &&
          sameProof(c.proof, preview.candidates[i]!.proof),
      )
    )
      return false;
    // All bounds and candidates verified before synchronous all-or-nothing admission.
    for (const c of fresh) this.exact.set(c.proof.version.sourceId, baselineAdmissionEntry(c));
    this.baselineDone = true;
    return true;
  }

  /**
   * Consume a single local preview and publish its exact complete inventory to
   * the durable ledger.  No live `existing` state is installed until the
   * guarded ledger commit has returned and a second complete observation still
   * has the identical native owners and descriptor proofs.
   *
   * This is intentionally host-private substrate: it has no production caller
   * in this slice and does not create a processing grant.
   */
  async admitInitialBaseline(
    context: LifecycleContext,
    preview: BaselinePreview<T>,
    ledger: DurableLifecycleLedger,
    reader: BoundedVaultReader,
    host: InitialBaselineAdmissionHost<T>,
  ): Promise<InitialBaselineAdmissionOutcome> {
    if (this.admissionPending) {
      this.sealLifecycle();
      return 'denied';
    }
    if (!preview || preview !== this.pending) return 'denied';
    this.pending = undefined;
    if (
      this.restorePending ||
      !this.current(context) ||
      this.baselineDone ||
      this.exact.size !== 0 ||
      this.eventSequence !== 0 ||
      this.lifecycleRevision !== 1 ||
      this.legacyTouched ||
      !this.legacy.pristine() ||
      !(ledger instanceof DurableLifecycleLedger) ||
      !(reader instanceof BoundedVaultReader) ||
      reader.rootId !== context.rootId ||
      !ledger.rootAvailable(context.rootId) ||
      !host ||
      !(host.signal instanceof AbortSignal) ||
      typeof host.current !== 'function' ||
      typeof host.monotonicNow !== 'function' ||
      typeof host.resolveNativeOwner !== 'function' ||
      !sameContext(preview.context, context)
    ) {
      this.sealLifecycle();
      return 'denied';
    }
    // Reserve the operation before invoking any callback. The host signal is a
    // one-shot epoch fence, and remains bound to a successfully admitted epoch.
    this.admissionPending = true;
    const capturedContext = this.context!,
      revision = this.lifecycleRevision,
      sequence = this.eventSequence;
    const { signal, current: hostCurrent, monotonicNow, resolveNativeOwner } = host;
    const abort = () => this.sealLifecycle();
    signal.addEventListener('abort', abort, { once: true });
    this.admissionSignalCleanup = () => signal.removeEventListener('abort', abort);
    const intact = (): boolean =>
      this.admissionPending &&
      !this.restorePending &&
      !signal.aborted &&
      this.current(capturedContext) &&
      this.lifecycleRevision === revision &&
      this.eventSequence === sequence &&
      !this.legacyTouched &&
      this.legacy.pristine() &&
      this.exact.size === 0 &&
      !this.baselineDone &&
      ledger.rootAvailable(capturedContext.rootId);
    return executeInitialBaseline({
      ledger,
      reader,
      preview,
      rootId: capturedContext.rootId,
      signal,
      hostCurrent,
      monotonicNow,
      resolveNativeOwner,
      intact,
      publish: (anchor) => {
        for (const candidate of preview.candidates)
          this.exact.set(candidate.proof.version.sourceId, baselineAdmissionEntry(candidate));
        this.baselineDone = true;
        this.durableEpoch = true;
        this.durableAnchor = anchor;
        this.durableSignal = signal;
      },
      finish: () => {
        if (!this.baselineDone) this.sealLifecycle();
        this.admissionPending = false;
      },
    });
  }

  /**
   * One explicit, host-serialized recovery attempt for a pristine opened
   * tracker. It never accepts caller-supplied snapshots or source proofs.
   * The host must synchronously abort its captured one-shot signal on every
   * authority loss, serialize ledger writes/close, and revalidate source proofs
   * again at every later policy-use boundary.
   */
  async restoreCommittedLifecycle(
    context: LifecycleContext,
    ledger: DurableLifecycleLedger,
    reader: BoundedVaultReader,
    host: LifecycleRestoreHost<T>,
  ): Promise<boolean> {
    if (this.admissionPending) {
      this.sealLifecycle();
      return false;
    }
    if (this.restoreUsed || this.restorePending || !this.current(context)) return false;
    this.restoreUsed = true;
    if (
      this.exact.size !== 0 ||
      this.eventSequence !== 0 ||
      this.lifecycleRevision !== 0 ||
      this.pending ||
      this.baselineDone ||
      this.legacyTouched ||
      !this.legacy.pristine() ||
      !(ledger instanceof DurableLifecycleLedger) ||
      !(reader instanceof BoundedVaultReader) ||
      reader.rootId !== context.rootId ||
      !host ||
      !(host.signal instanceof AbortSignal) ||
      typeof host.current !== 'function' ||
      typeof host.resolveNativeOwner !== 'function'
    ) {
      this.sealLifecycle();
      return false;
    }
    this.restorePending = true;
    const capturedContext = this.context!,
      signal = host.signal;
    const intact = () =>
      this.restorePending &&
      this.current(capturedContext) &&
      this.lifecycleRevision === 0 &&
      !this.legacyTouched &&
      host.signal === signal &&
      !signal.aborted;
    const current = () => intact() && host.current() === true && intact();
    let published = false;
    try {
      const candidate = await collectLifecycleRestoreCandidate({
        ledger,
        reader,
        host,
        rootId: capturedContext.rootId,
        current,
      });
      if (!candidate) return false;
      const { draft, loaded, committed } = candidate;
      const restored = draft.entries;
      if (!committed || !sameLedgerAnchor(committed.anchor, loaded.anchor) || !current())
        return false;
      // All native owners are resolved again after the last await. Detect
      // late substitution and duplicate ownership, including denied records.
      if (!draft.reauthenticate(loaded.snapshot.entries, host, intact)) return false;
      if (!current()) return false;
      // No callback/await between final fence and publication.
      for (const [path, entry] of restored) this.exact.set(path, entry);
      this.baselineDone = loaded.snapshot.baselineAdmitted;
      this.durableEpoch = true;
      this.durableAnchor = loaded.anchor;
      this.durableSignal = signal;
      const abort = () => this.sealLifecycle();
      signal.addEventListener('abort', abort, { once: true });
      this.admissionSignalCleanup = () => signal.removeEventListener('abort', abort);
      published = true;
      return true;
    } catch {
      return false;
    } finally {
      if (!published) this.sealLifecycle();
      this.restorePending = false;
    }
  }

  /**
   * Host-private, owner-serialized admission for one already-authenticated
   * native event. It never accepts caller proofs or a caller successor: both
   * the durable delta and full successor observation come from the tracker,
   * committed ledger and canonical reader.
   */
  async admitLiveTransition(
    context: LifecycleContext,
    ledger: DurableLifecycleLedger,
    reader: BoundedVaultReader,
    host: LifecycleRestoreHost<T>,
    input: LiveTransitionAdmission<T>,
  ): Promise<LiveTransitionAdmissionOutcome> {
    if (this.admissionPending) {
      this.sealLifecycle();
      return 'denied';
    }
    // Reserve before reading any caller-owned object, including accessors
    // and proxies. Capture the original authority before any reentrant code.
    this.admissionPending = true;
    return executeLiveTransition({
      context,
      ledger,
      reader,
      host,
      input,
      exact: this.exact,
      capture: () => this.captureLiveAuthority(ledger, reader),
      publish: (records, sequence, anchor) => {
        this.exact.clear();
        for (const [path, entry] of records) this.exact.set(path, entry);
        this.eventSequence = sequence;
        this.lifecycleRevision++;
        this.durableAnchor = anchor;
      },
      finish: (published) => {
        if (!published) this.sealLifecycle();
        this.admissionPending = false;
      },
    });
  }
  private captureLiveAuthority(
    ledger: DurableLifecycleLedger,
    reader: BoundedVaultReader,
  ): LiveAdmissionAuthority | null {
    const capturedContext = this.context,
      revision = this.lifecycleRevision,
      sequence = this.eventSequence;
    const signal = this.durableSignal,
      expectedAnchor = this.durableAnchor;
    if (
      !this.durableEpoch ||
      !expectedAnchor ||
      !signal ||
      !capturedContext ||
      this.restorePending ||
      !this.current(capturedContext) ||
      !this.baselineDone ||
      this.pending ||
      this.legacyTouched ||
      !this.legacy.pristine() ||
      !(ledger instanceof DurableLifecycleLedger) ||
      !(reader instanceof BoundedVaultReader)
    )
      return null;
    const intact = () =>
      ledger.rootAvailable(capturedContext.rootId) &&
      this.admissionPending &&
      !this.restorePending &&
      !signal.aborted &&
      this.current(capturedContext) &&
      this.lifecycleRevision === revision &&
      this.eventSequence === sequence &&
      this.durableAnchor === expectedAnchor &&
      this.durableSignal === signal &&
      !this.legacyTouched &&
      this.legacy.pristine();
    return {
      capturedContext,
      sequence,
      signal,
      expectedAnchor,
      intact,
      contextCurrent: (context) => this.current(context),
    };
  }
  /** Immutable bounded evidence for a future host-authorized ledger commit. */
  exportCommittedLifecycleEvidence(context: LifecycleContext): LifecycleRestoreEvidence | null {
    if (this.restorePending || this.admissionPending || !this.current(context)) return null;
    return projectLifecycleEvidence(this.exact, this.baselineDone);
  }
}
