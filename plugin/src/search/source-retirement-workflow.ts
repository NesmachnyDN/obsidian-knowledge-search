import type { RetirementPublication } from './retirement-publication';
import type { SourceAuthority } from './source-authority';
import type { RetirementPinLedger } from './retirement-ledger';
import type { EvidenceRole } from './optional-evidence-contracts';
import type { SharedRetirementTransaction } from './shared-retirement-transaction';
import type { ControllerRetirementExecutor } from './controller-retirement-executor';

/** Source promotion and explicit recovery through the existing common cut.
 * No independent source revision, drain marker, publication or retry state. */
export class SourceRetirementWorkflow {
  constructor(
    private readonly source: SourceAuthority,
    private readonly retirement: RetirementPinLedger<EvidenceRole>,
    private readonly transaction: Pick<
      SharedRetirementTransaction,
      | 'disposed'
      | 'explicitRetirementPending'
      | 'sharedAuthorityFault'
      | 'resetSharedState'
      | 'emit'
    >,
    private readonly publication: Pick<RetirementPublication, 'reserve' | 'complete'>,
    private readonly executor: Pick<ControllerRetirementExecutor, 'enqueueRetirement'>,
    private readonly revision: () => number,
    private readonly notifying: () => boolean,
  ) {}
  /** Source-event retirement can itself synchronously call abort listeners.
   * Run it only after the same logical shared reset as lexical search. */
  invalidateSource(obligations: readonly (() => void)[]): void {
    if (this.transaction.disposed) return;
    const revision = this.source.advance();
    for (const run of obligations) {
      // Capacity cannot recover before this synchronous enqueue completes.
      // Overflow is already latched; do not scan the full ledger again for
      // every remaining source callback in an oversized batch.
      if (!this.executor.enqueueRetirement({ kind: 'source', revision, run, attempted: false }))
        break;
    }
    // Nested source work joins the running wave. If the wave belongs to an
    // ordinary shared reset, revoke any lexical reservation made in its callbacks.
    if (this.retirement.sourceRunning) return;
    if (this.retirement.running) {
      // Promote the existing wave to source retirement even if there is no
      // concrete obligation. Its outer drain owns release of this barrier.
      this.retirement.startSourceDrain();
      this.transaction.resetSharedState(
        {
          phase: 'idle',
          message: 'Results cleared; search to verify current sources.',
          response: null,
        },
        undefined,
        true,
      );
      if (!this.transaction.disposed) this.publication.reserve();
      return;
    }
    this.transitionSourceRetirement(false);
  }
  private transitionSourceRetirement(retry: boolean): void {
    if (this.transaction.disposed || this.retirement.running || this.retirement.sourceRunning)
      return;
    // An evidence-only recovery can enter the source retirement barrier
    // without an earlier source event. Seal before that temporary loss.
    if (retry && !this.source.retirementPending) this.source.advance();
    if (!this.retirement.startSourceDrain()) return;
    try {
      if (retry) this.retirement.retryNonRunningNonRole();
      this.transaction.resetSharedState(
        {
          phase: 'idle',
          message: 'Results cleared; search to verify current sources.',
          response: null,
        },
        undefined,
        true,
      );
    } finally {
      this.retirement.finishSourceDrain();
      if (!this.transaction.disposed) this.transaction.emit();
      else this.publication.complete();
    }
  }
  recoverControlRetirement(action: 'pause' | 'cancel' | 'resume' | 'rebuild'): string | undefined {
    if (
      this.transaction.explicitRetirementPending ||
      (action === 'rebuild' && this.retirement.sharedOptionalPending)
    ) {
      // Rebuild is the explicit source-freshness recovery action; ordinary
      // search, settings changes and observer publication cannot retry it.
      if (
        action !== 'rebuild' ||
        this.notifying() ||
        this.retirement.sourceRunning ||
        this.source.hasActiveDrains ||
        this.source.hasDrainFailure ||
        this.retirement.overflow
      )
        return 'INTERNAL_FAILURE';
      const revision = this.revision() + 1;
      this.transitionSourceRetirement(true);
      if (this.transaction.disposed || this.revision() !== revision) return 'SUPERSEDED';
      if (this.transaction.sharedAuthorityFault || this.retirement.sharedOptionalPending)
        return 'INTERNAL_FAILURE';
    }
    return undefined;
  }
}
