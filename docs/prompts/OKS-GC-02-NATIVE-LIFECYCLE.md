# GC-02 residual — native lifecycle host binding and baseline presentation

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `421011ae13db9e21baad83432cac1bedddf39912` (#238).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Ownership and scope

SPEC CAP-01/06–11/14/17; ARCHITECTURE, ADR-0023–0027, SECURITY,
SDD and GC-00. Extract host binding, structural lifecycle observation,
baseline preview presentation and retirement reservation from the plugin
composition root. Reuse the same NewMaterialTracker, NativeLifecycleOwner,
InitialBaselineModal, and reload barrier map. The binding is one exact
owner/root/key/revision; NativeLifecycleOwner remains the sole ledger,
preview proof and physical drain authority. Preserve the host identity in
the context, native file identity, current reader/revision/rules, and
existing callback order. No second tracker, ledger, source permission,
activation path or new runtime dependency. The historical start path is
dormant at the base and must stay dormant in production. No change to
#155, provider activation, deployed plugin or Vault.

Preserve synchronous detachment/barrier reservation before retirement and
modal callbacks, prior rejected drain retention, idempotent physical
close, exact modal completion, stale preview and observer denial. Do not
put optional ledger drainage on Basic admission. Keep baseline modal
creation and localized notices in the UI adapter. Existing private test
probe follows the same binding to its new owner.

## Exit

Synthetic isolated native owner, baseline and plugin-lifecycle tests;
deterministic delayed observation/preview and exact barrier retirement
tests. Full Node/Python, typecheck, exact-base quality, build, licenses,
package and Publication Guard. Fresh independent exact-HEAD full-diff
review, Ready/CI/merge and four postmerge runs. Record normalized sizes;
no cumulative acceptance or size waiver.
