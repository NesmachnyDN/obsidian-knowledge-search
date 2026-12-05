# GC-04 residual — exact tracker plans and durable observation/restore execution

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md) and
[GC-04 tracker workflows](OKS-GC-04-TRACKER-WORKFLOWS.md).
Exact base: `fe5813c1d8dfffbb295064e61c38e43df51981cb`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve SPEC CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP, ADR-0017/0019/
0023–0027, SECURITY and SDD. Consolidate remaining baseline preview/confirmation
planning, durable admission host validation, committed observation and restore
execution. Reuse lifecycle-contracts, lifecycle-observation, lifecycle-restore-
projection, baseline/live execution and existing ledger/lock. Tracker is the
sole exact epoch and state owner: retain all map writes, pending preview identity,
sequence, revision, reservations, signal cleanup and final synchronous publication.
Pass only read-only entries and operation-specific captured fences or private
publication/finalization closures; no new mutable owner, grant, unchecked
public setter, durable ledger or shared context bag. Preserve read order around
caller-owned getters, synchronous reservation and one-shot consumption, original
async rejection and settlement boundaries, final anchor/owner reauthentication
and no await between final check and publication. Do not repair unrelated
historical behavior or enable dormant historical marking (ADR-0023).
No runtime provider, source write, real Vault, deployment, dependency, gate or
#155 changes. Target bounded methods <=60, new modules <=500, no new quality
debt; residual exact owner size requires actual GC-06 assessment, not a waiver.
Characterize reentrant restore/observation and one-shot baseline. Run focused
lifecycle/descriptor/policy tests, typecheck, exact-base quality, full Node/Python,
licenses/build/package, Publication Guard, independent full exact-HEAD review
and normal merge/postmerge CI.

Implementation ownership:
- `NewMaterialTracker` keeps the only mutable exact map, context/epoch,
  revision, sequence, preview, restore/admission reservations, cleanup and
  durable anchor/signal. All live installation and seal/finish writers remain
  private in that class. A shared exact durable-binding fence is used by
  observation and live admission; their distinct reservation and ledger-check
  ordering is preserved.
- `lifecycle-baseline-plan` computes immutable preview/confirmation plans
  over read-only inventory, with the original late context read. Exact
  preview consumption and map installation remain tracker-owned.
- `lifecycle-host-validation` consolidates identical instance/root checks
  and ordered host validation (including the baseline-only monotonic clock).
- `lifecycle-observation` executes the complete read-only observation and
  final native owner/anchor verification over a captured exact authority.
  The revision fence is captured after copying caller requests.
- `lifecycle-restore-projection` now executes the full restore observation,
  reauthentication, final synchronous publication capability and cleanup.
  Reservation occurs synchronously within the existing async rejection
  boundary; pre-try failures retain the original one-shot semantics.
- No new live map, mutable context, epoch or parallel workflow authority.
  Normalized class 713 -> 642; file 784 -> 713; no methods over 60 lines.
  Baseline plan 69 lines, host validation 35, observation 222, restore
  projection 181. The remaining exact owner's size is still a GC-06
  responsibility/size assessment obligation, not an accepted exception.
- Four new tests characterize reentrant restore getter, async rejection and
  one-shot attempt, retired observation request capture and exact preview
  consumption. Typecheck, focused 142/142 (four new tests rerun after fixture
  consolidation), exact-base quality ratchet lint322->319, clones325,
  format6, oversized26 unchanged, zero violations.
