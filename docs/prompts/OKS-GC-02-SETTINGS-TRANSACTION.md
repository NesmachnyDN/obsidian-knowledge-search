# GC-02 residual — Host settings transaction

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `7e0c17a9806ff44061ee0f24abd503538d502123` (#235).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Traceability and ownership

SPEC CAP-01/07–11/14/18; ARCHITECTURE host lifecycle and isolated role
admission; ADR-0023–0027; SECURITY, SDD, GC-00. Extract settings transaction
orchestration and persistence handoff into focused settings modules. Reuse
the sole SettingsLifecycleQueue, original reload-safe settings barrier map,
and actual SearchController, StandaloneHostLifecycleOwner and optional
resource owners. Keep host composition, storage key, source retirement and
resource construction in the plugin. No second queue, settings snapshot
authority, retry loop, resource owner, permission, or runtime import cycle.
Preserve existing dequeue, synchronous retirement and observer order,
persistence barrier identity, save rejection/durable recovery, original
runtime base, partial application, unload checks, exact shared source
retirement checks, graph/role configuration, restart and view-only path.
No additional async cut before retirement, persistence reservation, durable
publication or final admission release. No changes to native handoff queue,
runtime behavior, dependencies, gates, installed plugin, Vault or #155.

## Exit

Focused settings queue, plugin lifecycle, native scope, Advanced and dense
machine tests; deterministic negative control for write rejection/unload or
successor queue/barrier admission. Full Node/Python, typecheck, exact-base
quality, build/licenses/package and Publication Guard. Fresh independent
complete exact-HEAD review, Ready/CI/merge and four postmerge runs. Record
normalized class/file/method sizes; no cumulative acceptance or size waiver.
