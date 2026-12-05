# GC-01 residual — shared retirement transaction and pin execution

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Base: `8397cfcfb847ccdb680609f6ea198b7e3bb8d84c`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H,
ADR-0018/0019/0023–0027, SECURITY and SDD. Consolidate common synchronous
reset, source retirement/recovery, runtime settings and terminal transition
coordination. Move the terminal and settings flags with their writers.
Reuse exactly the existing SourceAuthority, RetirementPublication,
RetirementPinLedger, BasicRequestOwner and operation owners. Pin execution
has no second registry; derive the unique concrete-owner set from the
existing slots and ledger. One explicit common logical transaction owner
coordinates the cuts, reservations and publication; physical attempts
remain ledger-owned and source seals/drains remain SourceAuthority-owned.
No new independent admission authority, mutable context bag, extra await,
or generalized framework. Preserve reentrant cut order, terminal-only
overflow, before/after-signal abort failures, exact retry eligibility,
source promotion, independent Basic failure domains and pending-host hook
ownership. Preserve all public signatures, errors, probes and source/Basic
revision distinction. No gate/dependency/product/production Vault/installed
plugin/#155 changes.

New classes <=250 normalized lines, files <=500, methods <=60, zero new
quality debt. Targeted source/terminal/role/shared/graph/scoped/host lifecycle
regression and deterministic characterization of moved transaction ordering.
Full Node/Python, typecheck, exact-base quality, licenses/build/package,
Publication Guard, independent full pinned diff review and protected
merge/postmerge CI. No blanket size exception or cumulative acceptance.

Implementation ownership:
- `SharedRetirementTransaction` owns the sole disposed, terminal-retired
  and settings-changing flags and their transition writers; it coordinates
  the common Basic revision reservation, ordered sibling logical cuts,
  source seal, terminal seal, publication and post-wave completion.
  It does not duplicate the original source seal/drain, pin ledger or
  hook-reservation owner.
- `ControllerRetirementExecutor` derives the concrete-owner set by
  enumerating existing slots and ledger pins; owns bounded transfer and
  role retry orchestration over the original ledger. Physical callback
  attempt state remains ledger-owned.
- `SourceRetirementWorkflow` coordinates source promotion and explicit
  rebuild retry with the same shared transaction, source and ledger.
  No independent flags or alternate recovery path.
- Root retains channel-specific ports, exact slot enumeration and stable
  facade. Existing direct retirement/owner-count probes still read the
  same objects. New focused tests characterize nested reset succession
  and terminal logical seal versus physical execution.
- Normalized SearchController class 1477 -> 1206/file1685 -> 1409;
  shared transaction class249/file285, executor105/131, source99/108.
  No methods >60. Remaining composition and local source preview are
  subject to residual responsibility review, not a size waiver.
