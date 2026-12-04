# GC-04 — Dense host responsibility decomposition

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-04.
Exact base: `51a791205edd8443c77514d863dea8c6761c70f3` (#229).
Standard bounded PHASE_RUN, ITERATION profile; cumulative acceptance remains GC-06.

## Traceability and ownership

SPEC CAP-04/05/06/07/08/09/10/14/18, AC-11-POLICY-01–03;
ARCHITECTURE one dense generation and API policy; ROADMAP conditional AI gates;
ADR-0012/0015/0019/0022–0027; SECURITY, SDD and GC-00.
Keep ApiDenseHost's one revision/disposal, transport reservation, one-shot
preview, exact source retirement and storage lifecycle. Extract the exact
policy attempt/credential/expiry/drain owner; only a nominal read-only handle
exposes classification/configuration to the host. No second map, attempt,
credential authority, policy gate, storage, reader or source pipeline.
Separate request and preview projection, policy plan/renewal, grant/dispatch
and machine-result verification. Reuse the existing embedding-policy,
generation-policy, credential authority, dense index/retrieval, corpus lease,
advanced store and authority. Preserve the order of reservation, logical
revocation, credential revoke, source retirement and abort, exact cleanup;
no new await between final confirmation/publication checks and effects.
Preparation helper handoff is before the original final current-policy and
lease checks; exact request/preview/config/deadline and evidence remain pinned.
Machine verification retains its existing physical job through drain and
rechecks captured corpus and exact store generation; no provider call.
No runtime provider admission, public API, gate, dependency, Vault, deployment
or #155 change. Existing stricter pilot and Advanced/Dense exclusion stay.

## Validation and exit

Local exact-base quality ratchet, typecheck, Node full regression including
api-dense-*, dense-machine/UI/corpus, semantic-corpus-policy, policy suites and
synthetic plugin lifecycle; new deterministic machine verification retirement
and successor reservation regression. Python, build/licenses/package and
Publication Guard. Fresh independent complete exact-head review; Ready and
required CI, merge and 4 post-merge CI. Record normalized class/file/function
sizes, ownership and any residuals (not blanket exceptions). GC-05 follows.
