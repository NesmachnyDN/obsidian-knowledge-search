# GC-02 residual — optional Dense host composition

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `a2cb5d525108160ebe19255a06a155559a359e14` (#240).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Ownership and scope

SPEC AC-04/05/07/11, ARCHITECTURE, ADR-0023–0027, SECURITY and SDD.
Extract the single optional Dense host binding and its existing UI/machine
composition, attachment, synchronous close reservation and exact navigation
retirement pin. ApiDenseHost retains physical index/consent/operation
authority, DenseUiController/Machine retain their own shared DenseAuthority,
and SearchController retains the cross-role authority. Reuse shared
credential/gate, native matcher, reader/engine pairing and existing
ingestion/storage reload barrier; do not create a second slot, store,
provider, source authority or retry mechanism. Preserve order and timing of
host reads, policy selection, logical revoke before callbacks, retained
failed navigation obligation, machine/UI cleanup and detached close handoff.
Keep existing plugin API and synthetic private probes on the same objects.
No runtime dependency or gate changes, #155, provider activation, real Vault
access, deployment or installation.

## Exit

Focused Dense/host/native-scope/settings/reload tests including exact
detached close, reentrant replacement, stale completion and rejected prior
drain, and interrupted navigation retirement. Full Node/Python, typecheck,
exact-base quality, build, licenses, package and Publication Guard. Fresh
independent exact-HEAD full-diff review, Ready/CI/merge and four postmerge
runs. Record normalized sizes; no cumulative acceptance or size waiver.
