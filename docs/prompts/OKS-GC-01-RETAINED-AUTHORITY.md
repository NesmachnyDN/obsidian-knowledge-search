# GC-01 residual — retained generation validation and request boundary

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Base: `947bcf5d2696109d3c94723194abb4c20979ebac`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H, ADR-0018/0019,
0023–0027, SECURITY and SDD. Reuse the retained session store, existing
credential and policy authorities, scoped slot and retained workflows.
Move synchronous history/retained-generation validation into one cohesive
stateless collaborator; move prior-ID validation to the existing session
store, and request/property parsing to a neutral search input boundary
without changing public reexports. Controller remains the shared admission,
source, retirement and publication authority. No second state, credential,
policy, source, index, transport or permission. Preserve exact checks,
dynamic reads, callback order, typed errors and post-callback invalidation.
Do not restructure the shared control/retirement transaction in this slice.

Exit: deterministic negative control for selected history policy replacement
and request validation; existing retained/scoped/policy/terminal regressions,
full Node/Python, typecheck, exact-base quality ratchet, build/licenses/package
and Publication Guard, independent exact-HEAD review and normal protected
merge/post-merge checks. Record actual metrics and residual responsibility;
no gate, dependency, production Vault, installed plugin or #155 changes.
