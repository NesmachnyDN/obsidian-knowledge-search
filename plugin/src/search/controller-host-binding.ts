import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { Engine } from './retained-chat-contracts';
import type { RetirementTarget } from './retirement-publication';
import { failure, type ApiResult } from './controller-result';
import { safeCode, statusSnapshot, type SearchStatus } from './status';

export type ControllerAction = 'pause' | 'cancel' | 'resume' | 'rebuild';
type HostBindingPort = Readonly<{
  disposed(): boolean;
  invalidate(): void;
  emit(): void;
  revokeProfile(): void;
  basicAuthorityFault(): boolean;
  advancedStatus(): AdvancedHealth | undefined;
  ingestionStatus(): IngestionStatus | undefined;
  controlTransition(): boolean;
  recoverControlRetirement(action: ControllerAction): string | undefined;
  runtimeSettingsChanging(): boolean;
  sharedAuthorityFault(): boolean;
  pendingHostRetirement(): boolean;
  notifying(): boolean;
  revision(): number;
  invalidateForControl(retireHost: RetirementTarget | undefined): void;
}>;

/** Sole controller engine binding and configuration writer. Shared source and
 * retirement authorities remain with their existing owners. */
export class ControllerHostBinding {
  private engine?: Engine;
  private enabled = true;
  private paused = false;
  private error: string | null = null;

  constructor(private readonly port: HostBindingPort) {}
  get currentEngine(): Engine | undefined {
    return this.engine;
  }
  get isEnabled(): boolean {
    return this.enabled;
  }
  get isPaused(): boolean {
    return this.paused;
  }
  get currentError(): string | null {
    return this.error;
  }
  /** Logical detach only; terminal retirement owns the surrounding cut. */
  clearEngine(): void {
    this.engine = undefined;
  }
  attach(engine: Engine): void {
    if (this.port.disposed()) return;
    const replaced = this.engine !== undefined && this.engine !== engine;
    this.engine = engine;
    this.error = null;
    if (replaced) this.port.invalidate();
    else this.port.emit();
  }
  configure(enabled: boolean, paused: boolean, error: string | null = null): void {
    if (this.port.disposed()) return;
    this.enabled = enabled;
    this.paused = paused;
    this.error = safeCode(error);
    this.port.invalidate();
  }
  detach(): void {
    if (this.port.disposed()) return;
    this.clearEngine();
    this.port.revokeProfile();
    this.port.invalidate();
  }
  status(): SearchStatus {
    const failed = !this.port.disposed() && this.port.basicAuthorityFault();
    const engine = this.engine?.status();
    return statusSnapshot(
      failed && engine
        ? { ...engine, status: 'failed', generationId: null, error: 'INTERNAL_FAILURE' }
        : engine,
      !this.port.disposed() && this.enabled,
      this.paused,
      failed ? 'INTERNAL_FAILURE' : this.error,
      this.port.advancedStatus(),
      this.port.ingestionStatus(),
    );
  }
  control(
    action: 'pause' | 'cancel' | 'resume' | 'rebuild',
    retireHost?: RetirementTarget,
  ): ApiResult<{ cancelled: boolean | null }> {
    if (this.port.disposed()) return failure('DISABLED');
    if (this.port.controlTransition()) return failure('SUPERSEDED');
    const recovery = this.port.recoverControlRetirement(action);
    if (recovery) return failure(recovery);
    if (this.port.runtimeSettingsChanging()) return failure('SUPERSEDED');
    if (!this.enabled || !this.engine) return failure('DISABLED');
    if (
      this.port.sharedAuthorityFault() &&
      this.port.pendingHostRetirement() &&
      this.port.notifying()
    )
      return failure('INTERNAL_FAILURE');
    const engine = this.engine,
      revision = this.port.revision() + 1;
    try {
      this.port.invalidateForControl(retireHost);
    } catch {
      return failure('INTERNAL_FAILURE');
    }
    // The initial shared invalidation is synchronous. Do not execute a stale
    // control command after an observer supersedes its revision or detaches.
    if (!this.controlCurrent(engine, revision)) return failure('SUPERSEDED');
    if (this.port.sharedAuthorityFault()) return failure('INTERNAL_FAILURE');
    return this.executeControl(action, engine, revision);
  }
  private executeControl(
    action: ControllerAction,
    engine: Engine,
    revision: number,
  ): ApiResult<{ cancelled: boolean | null }> {
    try {
      const pause = action === 'pause' || action === 'cancel';
      const cancelled = pause ? engine.cancel() : (engine[action](), null);
      if (!this.controlCurrent(engine, revision)) return failure('SUPERSEDED');
      this.paused = pause;
      this.port.emit();
      if (!this.controlCurrent(engine, revision)) return failure('SUPERSEDED');
      return { apiVersion: 1, ok: true, value: { cancelled } };
    } catch {
      return failure('INTERNAL_FAILURE');
    }
  }
  private controlCurrent(engine: Engine, revision: number): boolean {
    return !this.port.disposed() && this.port.revision() === revision && this.engine === engine;
  }
}
