# GC-02 residual — native event dispatch and UI/probe registration

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `17de1d2c912e92680517c9fba0e56b17e82c3191` (#241).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Ownership and scope

SPEC AC-07/11/14/17, ARCHITECTURE, ADR-0023–0027, SECURITY and SDD.
Separate native source-event translation/dispatch from plugin startup;
reuse nativeSourceObligations, exact controller retirement ledger,
existing tracker and NativeLifecycleOwner. Retire lifecycle before path
consultation; pin path values and concrete source/probe owners before
retirement dispatch; preserve event categories, effective-policy guard,
rename order, and preview invalidation. Do not execute obligations in the
adapter or grant access. Extract existing view registration and optional
synthetic probe presentation/controller binding; retain HostPresentation,
ProbeController and Supervisor as their respective authority/process
owners. Preserve the existing hard denial of historical probe reads,
startup registration order, settings load/publish and terminal seal order,
exact unload cleanup ordering, private synthetic modal probe, and public
API. No new state authority, source write, activation, dependency, gate
change, #155, production Vault access or deployment.

## Exit

Focused native event, host lifecycle, settings and presentation tests;
deterministic event path/read ordering, exact retired owner replay and
effective-policy denial of legacy marking. Full Node/Python, typecheck,
exact-base quality, build, licenses, package and Publication Guard.
Independent exact-HEAD full-diff review, Ready/CI/merge and four postmerge
runs. Record normalized sizes; no cumulative acceptance or size waiver.
