# GC-02 residual — Advanced host adapters

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `9c926e28988550b660dc1e05bdf73d33ff83b2d3` (#237).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Traceability and ownership

SPEC CAP-01/06–11/14/17; ARCHITECTURE independent optional Advanced
transport and legacy scope restrictions; ADR-0009/0023–0027; SECURITY,
SDD, GC-00. Extract historical Advanced ingestion/retrieval/navigation
workflows and health transport startup/close orchestration from the
composition root. Keep public plugin commands and managers, reuse
the exact AdvancedHealthBridge, AdvancedIngestionManager,
AdvancedRetrievalManager and existing reload maps. One startup promise,
same prior process/storage barriers, same settings and source-revision
checks. Retain the single hard legacy source-route denial; no boolean
configuration or admission port that can enable those routes. No new
provider activation, data access, scope relaxation, source authority,
index, dependency, runtime cycle or changes to #155/deployment/Vault.

Preserve typed errors, denied-before-source-access behavior, historical
code and dynamic host checks, exact original source navigation guards,
legacy verified/ingest call boundaries, health-only opt-in semantics,
unload, config replacement, failed drain, and independent Basic readiness.

## Exit

Focused plugin lifecycle, Advanced health/retrieval/storage, hard scope,
native/dense tests; deterministic negative controls for legacy denial
before any host/manager call and stale/failed health startup barrier.
Full Node/Python, typecheck, exact-base quality, build, licenses, package
and Publication Guard. Fresh independent complete exact-HEAD review,
Ready/CI/merge and four postmerge runs. Record actual normalized sizes;
no cumulative acceptance or size waiver.
