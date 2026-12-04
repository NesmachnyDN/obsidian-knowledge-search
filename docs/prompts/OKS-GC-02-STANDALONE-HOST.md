# GC-02 residual — Standalone host startup and retirement workflows

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `44912cb663f843f075fdd7601842650956ea9da2` (#236).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Traceability and ownership

SPEC CAP-01/06–11/14/17; ARCHITECTURE standalone and host lifecycle;
ADR-0008/0023–0027; SECURITY, SDD, GC-00. Extract native standalone
startup and physical retirement orchestration from the composition root.
Reuse the sole StandaloneHostLifecycleOwner, BoundedVaultReader,
native exclusion lease, GenerationStore, WorkerMarkdownParser,
existing navigators and root/path reload barriers. Keep host settings,
optional role resource composition, shared retirement ledger and source
revision, storage purge and lifecycle/credential authority at existing
owners. No independent reader, index, authority, retry, reload map,
provider activation, or new dependency.

Preserve callback/await order, captured adapter and exact exclusions,
startup revision, root identity, prior shutdown barriers, attachment
unavailable fallback, worker close on failed construction, exact adopted
pair, reentrant retirement and native failure semantics. Reserve barriers
before any effects, retain failed physical drains, and do not wait on
the startup promise from its own failure path. Keep optional storage
drain distinct from native physical retirement; no change to #155,
production Vault, deployment or gates.

## Exit

Focused plugin lifecycle, standalone host owner, scope, attachment,
Advanced/dense coexistence and retirement tests; deterministic negative
control for barrier publication and stale startup/physical settlement.
Full Node/Python, typecheck, exact-base quality, build, licenses, package
and Publication Guard. Fresh independent exact-HEAD review, Ready/CI/merge
and four postmerge runs. Record actual normalized sizes; no cumulative
acceptance or size waiver.
