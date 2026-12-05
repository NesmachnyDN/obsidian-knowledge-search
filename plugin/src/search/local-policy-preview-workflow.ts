import { StandaloneError } from '../standalone/contracts';
import type { Engine } from './retained-chat-contracts';
import type { SourceAuthority, SourceRevisionSeal } from './source-authority';
import type { OptionalPolicyOperationOwner } from './optional-policy-operation-owner';
import type { RetirementPin } from './retirement-ledger';
import type { EvidenceRole } from './optional-evidence-contracts';

export type LocalPolicyPreview = {
  abort: AbortController;
  seal: SourceRevisionSeal;
  engine: Engine;
};
type PreviewSlot = Pick<
  OptionalPolicyOperationOwner<object, LocalPolicyPreview>,
  'currentLocalPreview' | 'claimLocalPreview' | 'releaseLocalPreview'
>;
type PreviewPort = Readonly<{
  engine(): Engine | undefined;
  enabled(): boolean;
  paused(): boolean;
  disposed(): boolean;
  runtimeSettingsChanging(): boolean;
  sharedTransition(): boolean;
  concreteAvailable(): boolean;
  revision(): number;
  enqueue(pin: RetirementPin<EvidenceRole>): void;
  drain(): void;
}>;

/** Read-only preview lifecycle over the single existing exact slot. */
export class LocalPolicyPreviewWorkflow {
  constructor(
    private readonly optionalPolicyOperations: PreviewSlot,
    private readonly source: Pick<SourceAuthority, 'capture' | 'authorityCurrent'>,
    private readonly port: PreviewPort,
  ) {}
  get current(): LocalPolicyPreview | undefined {
    return this.optionalPolicyOperations.currentLocalPreview();
  }
  /** Host-only read-only preview. No processing, disclosure or provider grant. */
  begin(): Readonly<{
    signal: AbortSignal;
    current(): boolean;
    release(): void;
  }> {
    const seal = this.source.capture(),
      engine = this.port.engine();
    if (
      !seal ||
      seal.retired ||
      !engine ||
      !this.port.enabled() ||
      this.port.paused() ||
      this.current ||
      !this.port.concreteAvailable() ||
      this.port.sharedTransition()
    )
      throw new StandaloneError('SOURCE_REJECTED');
    const owner = { abort: new AbortController(), seal, engine };
    if (!this.optionalPolicyOperations.claimLocalPreview(owner))
      throw new StandaloneError('SOURCE_REJECTED');
    const live = () =>
      this.current === owner &&
      !owner.abort.signal.aborted &&
      !seal.retired &&
      this.port.engine() === engine &&
      this.port.enabled() &&
      !this.port.paused() &&
      !this.port.disposed() &&
      !this.port.runtimeSettingsChanging();
    return Object.freeze({
      signal: owner.abort.signal,
      current: () => live() && this.source.authorityCurrent(seal.revision) && live(),
      release: () => {
        this.optionalPolicyOperations.releaseLocalPreview(owner);
      },
    });
  }
  revoke(): void {
    const owner = this.current;
    if (!owner) return;
    this.optionalPolicyOperations.releaseLocalPreview(owner);
    this.port.enqueue({
      kind: 'evidence',
      revision: this.port.revision(),
      owner: owner.abort,
      attempted: false,
      run: () => owner.abort.abort(),
    });
  }
  cancel(): void {
    if (!this.current) return;
    this.revoke();
    this.port.drain();
  }
}
