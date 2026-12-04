# GC-01 residual — Retained generation workflow responsibilities

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Exact base: `337324bd366a577adc4d7841ad713e9d72e74410` (#232).
Standard bounded PHASE_RUN, ITERATION profile; cumulative acceptance remains GC-06.

## Traceability and ownership

SPEC CAP-01/06–11/14/18; ARCHITECTURE retained chat and exact source evidence;
ROADMAP 06H and conditional generation policy; ADR-0019/0023–0027; SECURITY,
SDD, GC-00. Extract retained generation draft/attestation, preview, credential
binding, one-shot confirmation and bounded history projection/publication from
SearchController. Reuse RetainedGenerationLifecycle, RetainedChatSessionStore,
ScopedOperationLifecycle/ScopedRetrievalSlot, GenerationCredentialAuthority,
GenerationPolicyGate and existing EvidenceGenerator. No second role slot,
credential, mutable history, policy gate, deadline or provider pipeline.
Controller keeps shared admission, retirement, exact turn lookup, source and
Basic revisions, generation sequence and source/history publication fences.
Narrow operation-specific ports only; no controller object, service locator,
mutable cross-owner state bag or runtime import cycle. Preserve exact ordering
of every synchronous retirement, callback and guard, and post-await lease,
config, policy and credential checks. No extra await at publication or consent
consumption. Preserve public signatures, opaque session/turn identity, exact
one-shot draft/preview identity, credential revoke/physical settlement,
original turn deadline, typed error precedence, prior-question lineage and
history CAS. Keep Basic independence and optional profile denials.
No #155, Vault, deployment, dependency, gate, provider/runtime permission,
source, main or UI changes. No behavior changes.

## Validation and exit

Full Node/Python, typecheck, exact-base quality ratchet, build/licenses/package
and Publication Guard. Focused chat-scoped-retrieval, retained history/session,
policy and lifecycle tests; add deterministic negative control for stale
credential/preview/confirmation or history publication after exact retirement.
Independent complete exact-head review, Ready/CI/merge and four post-merge runs.
Record actual normalized class/file/method metrics and residual ownership;
no blanket exception or acceptance of the overall initiative from this slice.
