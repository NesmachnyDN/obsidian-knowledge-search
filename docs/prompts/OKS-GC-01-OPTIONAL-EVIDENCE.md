# GC-01 residual — Optional evidence workflows

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Exact base: `263c16fbb4c669ab8db5e89814f7f9f766637a47` (#234).
Standard bounded PHASE_RUN, ITERATION; final cumulative GC-06 remains open.

## Traceability and ownership

SPEC CAP-01/06–11/14/18; architecture evidence previews, exact consent and role
admission; ADR-0019/0023–0027; SECURITY, SDD and GC-00. Extract cohesive
optional evidence preparation, policy evaluation/preview and confirmation
execution from SearchController into focused modules. Keep one authoritative
PreparedEvidencePreviewOwner, ActiveEvidenceOperationOwner, EvidencePreviewExpiryOwner,
OptionalPolicyOperationOwner, GenerationTransitionOwner, GenerationCredentialAuthority,
GenerationPolicyGate, RerankRuntimeProfiles and dispatchConfirmedEvidence.
Keep controller shared admission, retirement pins, revision, exact publication
cuts and Basic independence. Narrow operation-specific ports, not a controller
object, universal mutable state bag or alternate authority; no runtime cycles.
Preserve exact callback/await order, error codes, one-shot consent consumption,
policy and credential rechecks, deadline and physical settlement, exact-slot
compare-and-set, role-specific failure retirement and observer reentry. Preserve
public API and existing private-probe coverage; no weaker tests, new dependency,
permission, gate, Vault, deployment, UI, main or #155 changes.

## Exit

Focused optional role, policy, credential, shared-authority and reentry tests;
add a deterministic negative control for stale preview/active operation or
late physical settlement. Full Node/Python, typecheck, exact-base quality,
build/licenses/package and Publication Guard. Independent complete exact-head
review, Ready/CI/merge and four postmerge runs. Record actual normalized
class/file/method sizes; no cumulative acceptance or size waiver.
