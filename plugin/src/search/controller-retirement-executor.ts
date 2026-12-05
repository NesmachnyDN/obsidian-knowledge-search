import type {
  RetirementPinLedger,
  RetirementPin,
  RetirementPinInspection,
} from './retirement-ledger';
import type { ActiveEvidenceOperation, EvidenceRole } from './optional-evidence-contracts';

type RetirementObligation = RetirementPin<EvidenceRole>;
type RetirementPinState = RetirementPinInspection<EvidenceRole>;
// One source callback budget, independent of concrete-owner admission.
export const MAX_SOURCE_RETIREMENT_OBLIGATIONS = 4096;
const MAX_CONCRETE_RETIREMENT_OWNERS = 8;
type RetirementExecutionPort = Readonly<{
  collectConcreteOwners(owners: Set<AbortController>): void;
  disposed(): boolean;
  terminalRetired(): boolean;
  notifying(): boolean;
  revokingSharedAuthority(): boolean;
  markOverflow(): void;
  notifyRole(): void;
  settled(): void;
  completePublication(): void;
}>;

/** Exact admission and pin-transfer coordination over the sole existing ledger.
 * No independent registry, source revision, retry authority or publication. */
export class ControllerRetirementExecutor {
  constructor(
    private readonly retirement: RetirementPinLedger<EvidenceRole>,
    private readonly host: RetirementExecutionPort,
  ) {}
  concreteOwners(): Set<AbortController> {
    const owners = new Set<AbortController>();
    this.host.collectConcreteOwners(owners);
    for (const owner of this.retirement.ownerPins()) owners.add(owner);
    return owners;
  }
  concreteAdmissionAvailable(candidate?: AbortController): boolean {
    const owners = this.concreteOwners();
    return (
      !this.host.disposed() &&
      !this.retirement.overflow &&
      (owners.size < MAX_CONCRETE_RETIREMENT_OWNERS ||
        (owners.size === MAX_CONCRETE_RETIREMENT_OWNERS && !!candidate && owners.has(candidate)))
    );
  }
  enqueueRetirement(obligation: RetirementObligation): boolean {
    if (!this.retirement.acceptsOwner(obligation.owner)) return false;
    if (
      obligation.kind === 'source' &&
      this.retirement.sourceCapacityReached(MAX_SOURCE_RETIREMENT_OBLIGATIONS)
    ) {
      this.host.markOverflow();
      return false;
    }
    if (obligation.kind !== 'source') {
      // Admission reserves the concrete owner before callbacks. Even an
      // inconsistent internal transfer must never discard an owned abort:
      // latch terminal-only overflow and retain the already owned obligation.
      const owners = this.concreteOwners();
      if (obligation.owner) owners.add(obligation.owner);
      if (owners.size > MAX_CONCRETE_RETIREMENT_OWNERS) this.host.markOverflow();
    }
    return this.retirement.enqueue(obligation);
  }
  drainRetirements(): void {
    this.retirement.drainWave({
      sourceBudget: MAX_SOURCE_RETIREMENT_OBLIGATIONS,
      concreteOwnerLimit: MAX_CONCRETE_RETIREMENT_OWNERS,
      concreteOwnerCount: () => this.concreteOwners().size,
      disposed: () => this.host.disposed(),
      terminalRetired: () => this.host.terminalRetired(),
      reportFailure: (pin) => this.reportRetirementFailure(pin),
      notifyRole: () => this.host.notifyRole(),
      settled: () => this.host.settled(),
    });
  }
  roleRetirement(role: EvidenceRole): RetirementPinState | undefined {
    return this.retirement.find((item) => item.role === role);
  }
  retireRoleAbort(
    role: EvidenceRole,
    active: ActiveEvidenceOperation | undefined,
    explicit: boolean,
  ): void {
    let item = this.roleRetirement(role);
    if (!item && active) {
      // A shared transition already owns this abort; do not retry it from a role callback.
      if (this.retirement.some((obligation) => obligation.owner === active.abort)) return;
      const owner = active.abort;
      const obligation: RetirementObligation = {
        kind: 'role',
        role,
        revision: active.revision,
        owner,
        run: () => owner.abort(),
        attempted: false,
      };
      // Only a ledger-owned callback may execute: terminal publication
      // observes that exact owner until its synchronous callback returns.
      if (!this.enqueueRetirement(obligation)) return;
      item = this.roleRetirement(role);
    }
    if (
      !item ||
      item.kind !== 'role' ||
      this.host.disposed() ||
      item.running ||
      this.retirement.running ||
      (item.attempted &&
        (!explicit || this.host.notifying() || this.host.revokingSharedAuthority()))
    )
      return;
    const result = this.retirement.executeRole(role);
    this.reportRetirementResult(result);
    if (this.host.disposed()) this.host.completePublication();
  }
  /** All concrete callbacks use the same registered running ownership. */
  private reportRetirementResult(
    result: ReturnType<RetirementPinLedger<EvidenceRole>['executeRole']>,
  ): void {
    if (result?.succeeded === false) this.reportRetirementFailure(result.pin);
  }
  private reportRetirementFailure(item: RetirementPinState): void {
    console.warn('SEARCH_RETIREMENT_OBLIGATION_FAILED', item.kind);
    // Actual disposal fixes retry eligibility. A callback already running
    // at that cut is final on failure, as is any terminal attempt.
    if (this.host.terminalRetired() && item.owner)
      console.warn('SEARCH_TERMINAL_RETIREMENT_FAILED');
  }
}
