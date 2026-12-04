# GC-04 — Exact lifecycle tracker workflow decomposition

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-04.
Exact base: `22145ae75d7f802fac194c5aa1188af98698cc3d` (#228).
Standard bounded PHASE_RUN, ITERATION profile; cumulative acceptance remains GC-06.

## Traceability and ownership

SPEC CAP-01/06/07/08/09/10/11/14/18 and AC-11-POLICY-01–03; ARCHITECTURE
host lifecycle and evidence; ADR-0017/0019/0023–0027; SECURITY, SDD and GC-00.
Keep NewMaterialTracker as one exact lifecycle authority: one map, epoch/context,
revision and event sequence; one pending preview, admission/restore reservation,
seal and durable anchor/signal. LegacyCreationEvidence remains separate and
cannot confer durable authority. Reuse lifecycle-contracts, lifecycle-observation,
lifecycle-restore-projection, lifecycle-transition-projection, ledger and lock.
Separate baseline plan/guard and durable workflows, restore and live transition
execution, observation verification. Any helper gets captured immutable inputs,
read-only entries and narrow synchronous exact-publication capabilities, not a
shared mutable state bag or alternate lifecycle owner. No unchecked public setter.

Reserve the original admission/restore guard before caller-owned accessors or
asynchronous operations wherever required by the existing contract. Preserve
one-shot preview identity, monotonic expiry, ledger CAS, source proof, native
owner and context/revision checks, exact abort cleanup, uncertain and committed-
not-live outcomes, and fail-closed seal. Keep final fence and live installation
synchronous with no intervening await or externally effectful callback; preserve
reservation release/failure ordering. Historical marking remains dormant under
ADR-0023. No public API change, new dependency, gate, provider, source write,
Vault, deployment or #155 change.

## Validation and exit

Local exact-base quality ratchet, typecheck, lifecycle baseline guard/ledger
baseline/transition/native lifecycle owner/descriptor equality tests, focused
negative regressions for reentry/retirement/late commit/owner replacement where
existing tests do not already prove the extracted seams; preserve all assertions.
Python, build/licenses/package and full Node/Python regression in CI. Fresh
independent exact-head full-diff review, normal Ready/merge, 4 post-merge CI.
Report normalized class/file/method sizes and remaining target deviations rather
than inventing exceptions. Residual tracker size remains open for focused
follow-up and GC-06 acceptance. ApiDenseHost follows this bounded workflow slice.
