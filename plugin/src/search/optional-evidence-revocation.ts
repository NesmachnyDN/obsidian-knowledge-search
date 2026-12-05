import { cancelActiveDeadline } from '../ai/active-deadline';
import type { GenerationCredentialAuthority } from '../ai/generation-credential';
import type { ActiveEvidenceOperationOwner } from './active-evidence-operation-owner';
import type { GenerationTransitionOwner } from './generation-transition-owner';
import type { OptionalEvidencePreviewOwner } from './optional-evidence-preview-owner';
import type {
  ActiveEvidenceOperation,
  EvidenceRole,
  OptionalEvidenceState,
} from './optional-evidence-contracts';

type RevocationPort = Readonly<{
  credential(): Pick<GenerationCredentialAuthority, 'revoke'>;
  disposed(): boolean;
  revision(): number;
  ownsRevision(revision: number): boolean;
  notifying(): boolean;
  state(role: EvidenceRole): OptionalEvidenceState | undefined;
  publish(role: EvidenceRole, state: OptionalEvidenceState): void;
  retiring(role: EvidenceRole): boolean;
  retireRole(
    role: EvidenceRole,
    active: ActiveEvidenceOperation | undefined,
    explicit: boolean,
  ): void;
  enqueueShared(role: EvidenceRole, active: ActiveEvidenceOperation): void;
}>;

/** Logical role cuts over exact slots. Physical abort execution, retry,
 * shared reset and terminal publication remain with the common ledger. */
export class OptionalEvidenceRevocation {
  constructor(
    private readonly previews: OptionalEvidencePreviewOwner,
    private readonly active: ActiveEvidenceOperationOwner<ActiveEvidenceOperation>,
    private readonly transitions: GenerationTransitionOwner,
    private readonly host: RevocationPort,
  ) {}

  private cutTransition(role?: EvidenceRole): void {
    const transition = this.transitions.cut(role);
    if (transition) this.host.credential().revoke(transition.owner);
  }

  private revokeCredential(operation?: ActiveEvidenceOperation): void {
    if (operation?.credential) this.host.credential().revoke(operation.credential.owner);
  }

  cutShared(): void {
    this.cutTransition();
    for (const role of ['reranking', 'generation'] as const) {
      this.previews.clear(role, false, true);
      const active = this.active.current(role);
      if (active) {
        this.revokeCredential(active);
        cancelActiveDeadline(active.context);
        this.host.enqueueShared(role, active);
      }
    }
  }

  cancel(role: EvidenceRole, explicit = false): boolean {
    if (this.host.disposed()) return false;
    const hadPreview = !!this.previews.snapshot()[role];
    const active = this.active.current(role);
    const revision = this.host.revision();
    this.cutTransition(role);
    this.revokeCredential(active);
    this.previews.clear(role);
    // Read after clearing: logical retirement can cause synchronous reentry.
    const previous = this.host.state(role);
    const current = active?.revision === this.host.revision() ? active : undefined;
    if (!hadPreview && !previous && !current) {
      const retiring = this.host.retiring(role);
      this.host.retireRole(role, active, explicit);
      return retiring && !this.host.retiring(role);
    }
    const error = this.cancellationCode(current, hadPreview, previous);
    if (!hadPreview && previous?.phase === 'error' && previous.error === error) {
      // Preserve explicit standalone notifications without observer recursion.
      this.host.retireRole(role, active, explicit);
      return this.host.ownsRevision(revision) && explicit && !this.host.notifying();
    }
    this.host.publish(role, { phase: 'error', error, hits: [] });
    this.host.retireRole(role, active, explicit);
    return this.host.ownsRevision(revision);
  }
  private cancellationCode(
    current: ActiveEvidenceOperation | undefined,
    hadPreview: boolean,
    previous: OptionalEvidenceState | undefined,
  ) {
    return current
      ? cancelActiveDeadline(current.context).code
      : !hadPreview && previous?.error === 'TIMEOUT'
        ? 'TIMEOUT'
        : 'CANCELLED';
  }
}
