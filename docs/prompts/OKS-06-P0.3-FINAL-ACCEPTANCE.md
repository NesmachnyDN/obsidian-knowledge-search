# OKS-06 P0.3 — final cumulative acceptance candidate

Status: maintainer-authorized aggregated PHASE_RUN, PHASE_CLOSE. Author implementation and evidence; independent acceptance pending. Base 4f332338d4387bb6e92e72f9c0c0e883bc891a29, tree 2fbd4d0c1b14eec6032dbb307722ca580f1bd3ca. One bounded phase PR with one final full-diff review under SDD. Authority: ADR-0019/0022–0026, SPEC CAP/AC-01/06–11/14/18, ROADMAP P0.3, SECURITY, SDD, HARD-SCOPE-1–5, EFFECTIVE-POLICY-1–3, POLICY.1–3, #149/#78/#79/#105. Preserve #155 Draft. No P1 implementation, actual providers, new format/platform claims, production Vault or source writes.

## Implementation and reuse

PR #164 intentionally denied native effective preview pending an independent real operation signal. Replace only this denial: SearchController reserves one bounded preview owner in the existing concrete-owner budget, uses the existing source seal and retirement ledger, and supplies its abort signal to the existing revocable engine preview with verified original proof. The main adapter checks exact reader, engine, root, active original identity and native scope; settings draft, file/leaf changes, source events, runtime settings and unload retire the operation. Settings presentation fences late results separately. Reuse the effective decision helper, existing parser, physical slots and verified re-read; no eligibility grant, credential or provider change. Ordinary Basic retains independent admission; real parser/reconcile and source handoff barriers remain.

Production diff (relative to base): main +29/-14, controller +31/-2, settings tab +14/-8; 3 files, +74/-24. One bounded operation slot and presentation invalidation state; no new authority, registry, lifecycle manager, scheduler, queue, storage schema, index, dependency or provider. Existing six barrier maps unchanged. No general ownership redesign. Author assessment: necessary and minimal, subject to independent review.

## Cumulative traceability matrix

Statuses denote previously independently accepted scope vs candidate evidence, not a phase approval. Existing accepted evidence is preserved unless a demonstrated regression contradicts it.

| ID | Normative source and production boundary | Evidence and remaining work | Status |
| --- | --- | --- | --- |
| GS1 | P0.3 plan; SearchController Basic pump, engine search | #162 accepted paired controls; held preview Basic control and full regression | ACCEPTED |
| GS2 | P0.3 plan; engine localRead/localSettlement, close | #162/#164 accepted physical-slot and handoff controls; preview uses same slots | ACCEPTED |
| GS3 | P0.3 plan; source seals, scoped reader, generation publication | #162/#164, hard-search-scope and revocable-engine tests | ACCEPTED |
| GS4 | P0.3 plan; navigator exact owner, drain | #163/#164 and native navigation | ACCEPTED |
| GS5 | P0.3 plan; retirement ledger, exact owners | #159/#162 and existing terminal/late-settlement tests | ACCEPTED |
| O1 | ADR-0026 and P0.2 contract; graph/scoped/rerank concrete pins | #159 independent historical RED/GREEN; preserve tests | ACCEPTED |
| O2 | Same; generation/rerank policy owner alias | #159 accepted paired controls | ACCEPTED |
| O3 | Same; prior B-01–B-07/#154 | #159 accepted regressions; no prior PR merge | ACCEPTED |
| O4 | Same; exact retirement and physical settlement | #159 accepted controls | ACCEPTED |
| O5 | Same; terminal attempts and failure retention | #159 accepted controls | ACCEPTED |
| O6 | Same; bounded concrete/source obligations | #159 accepted controls; preview counted in existing budget | ACCEPTED |
| O7 | Same; role isolation and Basic admission | #159/#162 accepted; held preview test | ACCEPTED |
| O8 | Same; deadlines, credentials, consent | #159/#164 accepted; no change | ACCEPTED |
| O9 | Same; full SDD gates | #159 accepted historical evidence; candidate gates separately required | ACCEPTED |
| HS1 | Native scope host contract; native matcher/reader | #164 independent acceptance; native default/empty/files/folders/pattern/sibling replay | ACCEPTED |
| HS2 | Same; host lifecycle, navigation, engine/reader drain | #163/#164; native rename/delete/replacement/disable/reload/restart/change-back; synthetic held operations | ACCEPTED |
| HS3 | Same; scoped Basic/optional route matrix | #164 bounded acceptance, preview denial superseded only in candidate; new native Graph/scoped/editor/Dense preflight and Chat history | IMPLEMENTED_NOT_ACCEPTED |
| HARD-SCOPE-1 | Immutable scope/reader | #146 and hard-search-scope tests | ACCEPTED |
| HARD-SCOPE-2 | Authenticated lexical restore | #150 and incompatible CURRENT/rollback tests | ACCEPTED |
| HARD-SCOPE-3 | Native exclusion adapter | #152 and native parity | ACCEPTED |
| HARD-SCOPE-4 | Revocable reader | #153 and reader drain regressions | ACCEPTED |
| HARD-SCOPE-5 | Revocable engine | #154 and terminal publication regressions; new preview integration pending review | IMPLEMENTED_NOT_ACCEPTED |
| EFFECTIVE-POLICY-1 | Pure current-proof effective decision | #145; effective-policy tests | ACCEPTED |
| EFFECTIVE-POLICY-2 | Shared role binding/current descriptor | #147; policy-1b/3a and role tests | ACCEPTED |
| EFFECTIVE-POLICY-3 / EP1 | Native settings/current-original preview | #148 settings substrate, #164 denial, candidate preview tests (absence/default, cancellation, same-byte substitution, reload) | IMPLEMENTED_NOT_ACCEPTED |
| EP2 / POLICY.1–3 P0 | Current scope, exact consent and role binding | Existing hosts, strict synthetic pilot, null unadmitted cloud profile; no wider activation. Native Chat mock, scoped Dense preflight and populated native Dense retirement/change-back verified | IMPLEMENTED_NOT_ACCEPTED |
| #149 | All admitted routes and derivative lifecycle | Prior bounded #164 and new native scope/restart/chat/Settings/populated Dense evidence; cumulative independent gate pending | IMPLEMENTED_NOT_ACCEPTED |
| #79 | Read-only current-original policy | Local Markdown preview implemented; unsupported attachment ownership remains denied; native Settings UI test added for independent re-acceptance | IMPLEMENTED_NOT_ACCEPTED |
| #78 | Shared role enforcement | P0 denials preserved; actual-provider, future profile/attachment/corpus activation not part of this candidate | EVIDENCE_REQUIRED |
| #105 | Cumulative program | Historical Gate A/Graph results preserved; P0 independent gates pending; future retrieval quality, format/platform breadth and release gates | EVIDENCE_REQUIRED |
| P1–P3 optional activations | ADR-0025 and roadmap | No activation; exact role/format/host gates and #70 remain | DEFERRED_BY_APPROVED_CONTRACT |

## Route and derived-state disposition

| Route/derivative | Current enforcement | Evidence/limitation |
| --- | --- | --- |
| Basic/Properties/API/CLI | Native scope -> scoped reader -> revocable engine | Native literal/Properties, allowed siblings and zero excluded descriptor reads; GS/O regression |
| Navigation | Existing exact path/hash/locator and physical navigator drain | #163/#164 plus native allowed open |
| Local Graph | Scoped catalog and exact current lease | Native selected allowed/denied; synthetic held and retired graph tests; in-memory cache fenced |
| Scoped retrieval and editor | Exact scope/membership; editor exclusion before getValue | Native allowed and denied retrieval/active note and editor scope; synthetic zero editor reads |
| Chat/history/generation | Scoped retrieval, verified history, exact one-shot synthetic consent; unadmitted prospective profile null | Native mock two authorized requests, exclusion/change-back invalidates history and stale preview; no real provider |
| Rerank | Existing scoped verification and strict pilot; prospective cloud profile null | Accepted synthetic role tests; no new actual-profile claim |
| Dense | Scoped corpus before preview, exact lexical generation/space, exact consent and fresh evidence; existing host/store close | Native excluded preflight zero reads, allowed preview; existing API-dense generation/retrieval tests. Native populated-index scope change retires pending preview/UI, rejects excluded corpus and wider generation before mock request, preserves Basic sibling; change-back never revives old preview, fresh rebuild and hybrid result use exactly two authorized fixture requests |
| Effective preview | Source seal plus exact operation signal; verified original re-read; local decision only | Native host positive/negative, synthetic cancellation/change-back/settings/same-byte/unload; native Settings UI denied/eligible, draft invalidation and unchanged original verified in isolated host; independent re-acceptance required |
| Historical Advanced/probe/marking lifecycle | Typed denial before independent content path; no full inventory from scoped reader | #164 route matrix; native Advanced ingestion/index/search denials; historical safeguards unchanged |
| Attachments/extraction cache/portable artifacts | No admitted native route for independent legacy source access or artifact activation | Explicit denial or no route; no future format/ownership claim |

Lexical CURRENT and authenticated rollback: incompatible restored generations cannot become visible; existing hard-search-scope tests exercise a damaged CURRENT with wider authenticated PREVIOUS, zero hits while reconciling, restart and allowed sibling recovery. Storage GC deletes only unreferenced generation blobs after publication; CURRENT/PREVIOUS/INFLIGHT_PREVIOUS remain protected. Do not equate logical invisibility, revocation, actual operation settlement and physical deletion. Graph is memory-derived; history is session-owned and cleared on source changes; old host close fences Dense preparations and drains actual active operations, while persisted Dense data requires exact lexical generation, space and verified scope before reuse. No proof of wholesale physical deletion of historical derivatives, no original deletion. Historical Advanced/cache bytes may remain inaccessible to this host profile; do not activate or purge them simply to obtain a cleanup claim.

## Validation and exit

Run existing full Node/Python, typecheck/build/license/package/PR metadata/audit and sanitized publication checks; native synthetic scope and chat scenarios in separate no-route profiles. Record exact committed base/head/tree, package hashes/sidecar, synthetic log hashes, exits and limitations in PR evidence after commit. Native host version 1.15.1 Linux only. Independent review of the initial candidate required populated Dense native retirement/recovery (B-165-01) and real Settings preview interaction (B-165-02). Both additional native scenarios have passed author validation using existing isolated synthetic harnesses; their remediation is test-only. The populated Dense test demonstrates logical retirement, incompatible-generation denial and fresh recovery; no claim of wholesale physical deletion of historical derived data. Independent review must verify exact current-head attestation (B-165-03). Exact-head hashes belong to the separate PR attestation, not a self-referential tracked commit. The author cannot certify independent review. Retain Draft and all incomplete issue gates pending independent exact-HEAD full-diff review and actual CI. No merge or P0/P1 readiness claim while mandatory evidence is missing. Rollback: revert this candidate without modifying originals or prior accepted contracts.
