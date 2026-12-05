import { StandaloneError } from '../standalone/contracts';
import type { BasicRequestOwner } from './basic-request-owner';
import type { SourceAuthority } from './source-authority';
import type { RetirementPinLedger } from './retirement-ledger';
import {
  RetirementPublicationUnavailable,
  type RetirementPublication,
  type RetirementTarget,
} from './retirement-publication';
import { failure } from './controller-result';
import { safeCode, type UiState } from './status';
import type { EvidenceRole } from './optional-evidence-contracts';

type SharedRetirementPort = Readonly<{
  deliveringLifecycle(): boolean;
  hasLifecyclePending(): boolean;
  notifying(): boolean;
  clearHistory(): void;
  revokeLocalPreview(): void;
  publishState(state: UiState): void;
  revokeGraph(): void;
  revokeScoped(): void;
  cutEvidence(): void;
  drain(): void;
  releaseRetiredScoped(): void;
  revokeProfile(): void;
  clearSessions(): void;
  sealCredential(): void;
  detachEngine(): void;
  clearPreviews(): void;
  clearEvidenceObservers(): void;
}>;

/** The common synchronous authority transaction. Its three lifecycle flags
 * move with their only writers. Source seals, pin attempts, and hook
 * reservations stay with the original exact owners. */
export class SharedRetirementTransaction {
  private closed = false;
  private retired = false;
  private settingsChanging = false;
  constructor(
    private readonly basic: BasicRequestOwner,
    private readonly source: SourceAuthority,
    private readonly retirement: RetirementPinLedger<EvidenceRole>,
    private readonly publication: RetirementPublication,
    private readonly host: SharedRetirementPort,
  ) {}
  get disposed(): boolean {
    return this.closed;
  }
  get terminalRetired(): boolean {
    return this.retired;
  }
  get runtimeSettingsChanging(): boolean {
    return this.settingsChanging;
  }
  get explicitRetirementPending(): boolean {
    return this.source.retirementPending || this.retirement.pending();
  }
  get basicRetirementPending(): boolean {
    return this.source.retirementPending || this.retirement.pending(true);
  }
  get sharedAuthorityFault(): boolean {
    return this.retirement.sharedHookFault || this.explicitRetirementPending;
  }
  get basicAuthorityFault(): boolean {
    return this.retirement.sharedHookFault || this.basicRetirementPending;
  }
  terminalRetirementBusy(): boolean {
    return (
      this.publication.sharedResetDepth > 0 ||
      this.retirement.running ||
      this.retirement.sourceRunning ||
      this.retirement.some((item) => !!item.running)
    );
  }
  terminalPublicationBlocked(): boolean {
    return (
      this.disposed &&
      (!this.terminalRetired || !this.publication.hookOwned || this.terminalRetirementBusy())
    );
  }
  emit(final = false, retireHost?: RetirementTarget, requireRetirement = false): void {
    if (this.disposed && !final) return;
    if (
      !this.disposed &&
      this.basicRetirementPending &&
      !this.retirement.running &&
      !this.retirement.sourceRunning
    )
      this.failRetirement();
    try {
      this.publication.request(retireHost, requireRetirement);
    } catch (error) {
      if (error instanceof RetirementPublicationUnavailable)
        throw new StandaloneError('INTERNAL_FAILURE');
      throw error;
    }
  }
  sharedRetirementTransition(fault = this.sharedAuthorityFault): boolean {
    return (
      this.disposed ||
      fault ||
      this.publication.sharedResetDepth > 0 ||
      this.publication.revokingSharedAuthority ||
      this.host.deliveringLifecycle() ||
      this.host.hasLifecyclePending()
    );
  }
  sharedAuthorityTransition(): boolean {
    return (
      this.runtimeSettingsChanging || this.retirement.running || this.sharedRetirementTransition()
    );
  }
  /** Only the ordinary lexical result route may ignore a detached optional pin. */
  basicNavigationTransition(): boolean {
    return (
      this.runtimeSettingsChanging ||
      this.retirement.running ||
      this.sharedRetirementTransition(this.basicAuthorityFault)
    );
  }
  /** Fence admission before observers or persistence can yield. Failed retirement
   * remains latched independently of the settings transaction's lifetime. */
  beginRuntimeSettingsChange(
    retire: RetirementTarget | undefined,
    revokeRerankProfile: boolean,
  ): void {
    if (
      this.disposed ||
      this.explicitRetirementPending ||
      this.retirement.running ||
      this.publication.revokingSharedAuthority ||
      (this.sharedAuthorityFault && this.host.notifying())
    )
      throw new StandaloneError('INTERNAL_FAILURE');
    this.settingsChanging = true;
    this.source.advance();
    this.resetSharedState(
      {
        phase: 'idle',
        message: 'Results cleared; search to verify current sources.',
        response: null,
      },
      undefined,
      true,
    );
    if (this.disposed) return;
    if (revokeRerankProfile) this.host.revokeProfile();
    this.emit(false, retire, true);
    if (this.explicitRetirementPending) throw new StandaloneError('INTERNAL_FAILURE');
  }
  endRuntimeSettingsChange(): void {
    this.settingsChanging = false;
  }
  invalidate(): void {
    if (!this.disposed) this.invalidateState(true);
  }
  resetSharedState(
    state: UiState,
    reserve?: (revision: number) => void,
    invalidateHistory = false,
  ): number {
    const revision = this.basic.reset(failure('SUPERSEDED'));
    this.publication.beginReset();
    try {
      // Commit ownership and reserve the new job before synchronous abort
      // callbacks. A nested reset or terminal seal can then settle that job,
      // never be overwritten by the interrupted caller, and own publication.
      // Ordinary Basic Search is not a chat authority transition.  Source,
      // runtime, provider or host revocation must clear history before any
      // cancellation callback can reenter.
      if (invalidateHistory) {
        this.host.clearHistory();
        this.host.revokeLocalPreview();
      }
      this.host.publishState(state);
      this.host.revokeGraph();
      reserve?.(revision);
      this.host.revokeScoped();
      this.cutEvidenceAndDrain();
      if (
        !this.disposed &&
        !this.retirement.running &&
        (this.retirement.blockingBasicPins || this.retirement.overflow)
      )
        this.failRetirement();
      return revision;
    } finally {
      this.publication.endReset();
      // A nested search may already have published, but dispatch must wait
      // for the outermost abort wave to finish.
      // Only a superseding transition owns a deferred reservation here.
      // The surviving caller still owns its ordinary explicit publication.
      if (this.basic.currentRevision !== revision) this.publication.complete();
    }
  }
  failRetirement(): void {
    this.basic.rejectPending(failure('INTERNAL_FAILURE'));
    this.host.publishState({ phase: 'error', message: 'INTERNAL_FAILURE', response: null });
  }
  ownsRevision(revision: number): boolean {
    return !this.disposed && this.basic.currentRevision === revision;
  }
  invalidateState(
    invalidateHistory = false,
    final = false,
    retireHost?: RetirementTarget,
    requireRetirement = false,
  ): void {
    const revision = this.resetSharedState(
      {
        phase: 'idle',
        message: 'Results cleared; search to verify current sources.',
        response: null,
      },
      undefined,
      invalidateHistory,
    );
    if (this.ownsRevision(revision)) this.emit(final, retireHost, requireRetirement);
  }
  message(error: string): void {
    if (this.disposed) return;
    // Publish only the committed transition; no continuation after observers.
    const revision = this.resetSharedState({
      phase: 'error',
      message: safeCode(error)!,
      response: null,
    });
    if (this.ownsRevision(revision)) this.emit();
  }
  afterWave(): void {
    this.host.releaseRetiredScoped();
    if (
      !this.disposed &&
      !this.publication.sharedResetDepth &&
      !this.retirement.sourceRunning &&
      this.explicitRetirementPending &&
      !this.publication.pending
    )
      this.publication.reserve();
    this.publication.complete();
  }
  /** Commit the terminal snapshot without calling host teardown or observers.
   * The plugin seals all sibling authorities before any cancellation callback. */
  sealTerminal(): void {
    if (this.disposed) return;
    this.closed = true;
    this.source.retireSeal();
    this.host.clearSessions();
    this.host.sealCredential();
    this.host.revokeGraph();
    this.host.revokeScoped();
    this.host.detachEngine();
    this.basic.reset(failure('SUPERSEDED'));
    this.host.publishState({
      phase: 'idle',
      message: 'Results cleared; search to verify current sources.',
      response: null,
    });
    this.host.clearPreviews();
    this.host.clearEvidenceObservers();
    this.host.revokeProfile();
  }
  dispose(): void {
    this.sealTerminal();
    if (this.terminalRetired) return;
    this.retired = true;
    // Abort can synchronously invoke listeners; every old publication right
    // and both consent capabilities have already been revoked.
    // Terminal disposal stops source-owner processing but must still attempt
    // both pinned evidence aborts, even if unload reenters an active wave.
    this.retirement.prepareTerminal();
    this.publication.reserve();
    try {
      this.cutEvidenceAndDrain();
    } finally {
      this.publication.complete();
    }
  }
  private cutEvidenceAndDrain(): void {
    this.host.cutEvidence();
    this.host.drain();
  }
}
