# GC-01 residual — scoped operation admission and verified history read

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Base: `20f49202a8b36ada8db33ff0e4ea73edf7ca405c`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

## Ownership and traceability

Preserve CAP-01/06–11/14/18, ARCHITECTURE and ROADMAP 06H, ADR-0018/0019
and 0023–0027, SECURITY, SDD and the accepted GC-00 design.
Reuse the existing ScopedOperationLifecycle/ScopedRetrievalSlot,
RetainedChatSessionStore, active deadline, scoped execution and verified
history execution. Extract operation construction, exact reservation,
deadline/timer wiring and settlement handoff for admitted scoped retrieval
and local verified history reads. Controller retains ordered cross-role
admission, source and Basic revisions, engine/port and session identity
checks, shared retirement/publication authority and exact retirement cuts.
No new physical slot, credential/policy owner, history store, index,
source access or role admission. Preserve typed failures and synchronous
reservation before any effectful engine/configuration callback; retain
exact post-await checks, physical settlement and stale successor exclusion.

## Exit

Focused synthetic scoped retrieval, retained history, source revision,
shared authority and terminal retirement tests. Strengthen reentrant
reservation coverage with deterministic exact stale-cancel/successor checks.
Full Node/Python, typecheck, exact-base quality ratchet, build/licenses,
package and Publication Guard; independent exact-HEAD full-diff review,
protected merge and post-merge CI. Record actual metrics and residual
responsibilities. No new dependency, gate, provider calls, real Vault
access, deployment, #155 change or size exception.
