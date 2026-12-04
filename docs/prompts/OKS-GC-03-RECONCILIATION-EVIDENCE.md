# GC-03 — Reconciliation lifecycle and attachment navigation decomposition

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-03.
Exact base: `be4dfcb4592f1a7c2a9f56babb89fa57f2d4d340` (#227).
Standard bounded PHASE_RUN, ITERATION profile; cumulative acceptance remains GC-06.

## Traceability and ownership

SPEC CAP-01/02/03/06/07/08/09/10/17/18, ARCHITECTURE standalone
retrieval, lifecycle and evidence, ADR-0008/0017/0023–0027, SECURITY and SDD.
Existing GenerationReconciliationState remains the single generation, revision,
pending-work, publication-cut, attachment-run cancellation and maintenance
outcome owner. EngineLifecycle owns the one physical reconciliation promise,
initialization/pause/stop, configured segmented store and status projection.
It observes the original engine's source seal and existing local read owner;
no second source, generation, parser, scheduler or publication authority.
Reconciliation execution reuses the inventory, extraction, publication planner
and original stores. Split candidate preparation/reauthentication from commit;
any new async handoff is before the final scope/revision cut, with no await
added between that cut and publication planning/admission. All original
per-source checks, cooperative yields, CURRENT fence, commit outcome, uncertain
publication, dirty obligation requeue and exact physical drain remain binding.

Attachment navigation receives a captured canonical generation and existing
scope, original reader, attachment cache verification and linked-card resolver.
Preserve the order of cloning, role/locator/version checks, nested attachment
verification, currentness after awaits, final hard-scope check and card proof.
No alternate evidence, source write, parser/reader, index or provider route.
The facade keeps only composition, original source seal and public delegation.
Reuse existing focused modules and owners instead of a new generic framework.

## Validation and exit

Existing generation-reconciliation, publication interruption/recovery,
standalone/revocable scope, graph, policy, dense/chat, segmented and practical
format tests; exact owner probe paths migrate without weakening assertions.
New deterministic attachment-run exact cancellation/release and navigation
revision-retirement regressions. Local exact-base quality ratchet, typecheck,
focused runtime regression, build/licenses/package checks, full Node/Python
regression in required CI and fresh independent exact-HEAD full-diff review;
normal Ready/merge and post-merge CI. Report remaining target deviations for
GC-06; do not claim phase or runtime release acceptance from a green build.
No changes to dependencies, gates, public API, #155, Vault or deployment.
