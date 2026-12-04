# GC-03 — Graph operation ownership and query execution

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-03.
Exact base: `095ebe7a886de484cc544b46f97cf83732ab52f6` (#224).
Standard bounded PHASE_RUN, ITERATION profile; not GC-03 or initiative acceptance.

## Traceability and design

SPEC CAP-01/06/07/08/09/10, ARCHITECTURE optional source-aware graph
projection, ROADMAP OKS-06B, ADR-0020/0023/0024, SECURITY and SDD.
The existing engine mixes graph mapping, invalidation, graph projection
publication, local graph query and retained-result verification with
generation and reconciliation. Move mapping, revision, cache and exact
graph lease into one graph operation owner; move local graph query and
retained verification into a stateless adapter using that lease.
Retain existing authenticated graph catalog, projection, materialization,
source verification and canonical lexical search. No second index,
reader, physical reservation, scope, generation, reconciliation,
or publication authority. No provider dispatch or behavior expansion.

The engine supplies explicit scope observation/seal, current generation,
passive readiness, publication uncertainty, source/parser, exact physical
reservation, version-hint comparison, verification timestamp commit and
reconciliation ports. Graph-specific state has one writer. No new
generation cache or independently acquired reader. Preserve evaluation
and await ordering, deadline/abort classification, synchronous reservation
after passive admission, exact physical drain, callback-observed
revocation, stale mapping rejection, cache invalidation and Basic
independence. Preserve existing source proof and graph bounds.

## Validation and exit

- Existing standalone graph, revocable-engine-scope, standalone, policy,
  dense and scoped chat tests; migrate internal probes to the actual
  graph cache owner without weakening assertions.
- Deterministic new test: mapping replacement during a held physical
  graph read rejects the old lease, successor cannot acquire the shared
  slot early, late drain cannot retire the new mapping, and successor
  projection succeeds after drain.
- Exact-base quality ratchet, typecheck, full Node/Python regression,
  licenses, build, packaging and applicable CI; fresh independent
  complete exact-HEAD review and normal merge/post-merge checks.
- No changes to public API, gates, dependencies, other slices, #155,
  deployment or production Vault. Synthetic fixtures only.
