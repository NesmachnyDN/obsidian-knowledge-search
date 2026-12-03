/** The trusted host target is retained by identity until its exact callback runs. */
export type RetirementTarget = Readonly<{ invalidate(): void }>;

/** Internal classification only; the controller maps it to its public error. */
export class RetirementPublicationUnavailable extends Error {}

export type RetirementPublicationState = Readonly<{
  disposed: boolean;
  terminalReady: boolean;
  retirementRunning: boolean;
  sourceRetirementRunning: boolean;
  basicRetirementPending: boolean;
  sharedAuthorityFault: boolean;
  notifying: boolean;
}>;

/**
 * Narrow effects and facts required by the synchronous shared-publication cut.
 * Pin draining, source sealing and observer membership remain with their
 * existing owners; this transaction owns only reservation, host retirement and
 * the nested shared-reset fence that makes that cut reentrant-safe.
 */
export type RetirementPublicationPort = Readonly<{
  state(): RetirementPublicationState;
  revokeSharedAuthority(): void;
  reservePublication(revoking: boolean): void;
  recoverFromHookFailure(): void;
  clearSharedHookFault(): void;
  drainNotifications(continueWave: boolean): void;
  failRetirement(): void;
}>;

/**
 * The one synchronous owner of shared publication reservation and the trusted
 * host callback. Nested resets and nested host requests join this transaction;
 * no observer can consume its reservation or retry its failed callback.
 */
export class RetirementPublication {
  private revoking = false;
  private resetDepth = 0;
  private state?: 'hook-pending' | 'hook-owned';
  private pendingHost?: RetirementTarget;

  constructor(private readonly port: RetirementPublicationPort) {}

  get revokingSharedAuthority(): boolean {
    return this.revoking;
  }
  get sharedResetDepth(): number {
    return this.resetDepth;
  }
  get pendingHostRetirement(): RetirementTarget | undefined {
    return this.pendingHost;
  }
  get pending(): boolean {
    return this.state === 'hook-pending';
  }
  get hookOwned(): boolean {
    return this.state === 'hook-owned';
  }

  beginReset(): void {
    this.resetDepth++;
  }
  endReset(): void {
    this.resetDepth--;
  }

  /** A completed observer wave may release only a non-terminal, non-pending cut. */
  settleNotifications(terminalBlocked: boolean): boolean {
    if (terminalBlocked || this.pending) return false;
    this.state = undefined;
    return true;
  }

  reserve(): void {
    this.port.reservePublication(this.revoking);
    this.state = this.revoking ? 'hook-owned' : 'hook-pending';
  }

  request(retireHost?: RetirementTarget, requireRetirement = false): void {
    const state = this.port.state();
    if (requireRetirement && (this.revoking || (state.sharedAuthorityFault && state.notifying)))
      throw new RetirementPublicationUnavailable('shared retirement unavailable');
    if (retireHost && !this.pendingHost) this.pendingHost = retireHost;
    this.reserve();
    this.complete(retireHost, requireRetirement);
  }

  /** Consume a reservation exactly once after the outer synchronous cut returns. */
  complete(retireHost?: RetirementTarget, requireRetirement = false): void {
    if (!this.readyToComplete()) return;
    if (!this.pending) {
      this.port.drainNotifications(false);
      return;
    }
    const state = this.port.state();
    if (!state.disposed && state.basicRetirementPending) this.port.failRetirement();
    if (!state.disposed && state.sharedAuthorityFault && this.pendingHost && state.notifying) {
      this.state = 'hook-owned';
      return;
    }
    this.state = 'hook-owned';
    this.revoking = true;
    try {
      this.invokeHostRetirement(retireHost);
    } catch (error) {
      this.port.recoverFromHookFailure();
      if (requireRetirement) throw error;
    } finally {
      this.revoking = false;
      this.port.drainNotifications(true);
    }
  }

  private readyToComplete(): boolean {
    const state = this.port.state();
    return !(
      this.revoking ||
      this.resetDepth ||
      state.retirementRunning ||
      state.sourceRetirementRunning ||
      (state.disposed && !state.terminalReady)
    );
  }

  private invokeHostRetirement(retireHost: RetirementTarget | undefined): void {
    this.port.revokeSharedAuthority();
    const pending = this.pendingHost;
    pending?.invalidate();
    this.pendingHost = undefined;
    if (retireHost && retireHost !== pending) {
      this.pendingHost = retireHost;
      retireHost.invalidate();
      this.pendingHost = undefined;
    }
    this.port.clearSharedHookFault();
  }
}
