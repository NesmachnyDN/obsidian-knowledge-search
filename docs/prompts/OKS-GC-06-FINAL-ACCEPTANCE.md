# OKS GC-06 — Cumulative architecture audit and final acceptance

Issue [#200](https://github.com/NesmachnyDN/obsidian-knowledge-search/issues/200);
parent [GC-00](OKS-GC-00-DECOMPOSITION.md); standard bounded PHASE_RUN.
Exact accepted base: `fc158a5580cc839faa1e972be4d6cee2b57993d3`;
original audit base: `87bcbb4e8075c136ee3a0c757e851c0dde69db4d`.
Status: candidate contract; not final acceptance.

Authority: SPEC CAP-01/06–11/14/17/18, ARCHITECTURE, ROADMAP,
ADR-0023–0027, SECURITY, SDD and CODE_QUALITY_STANDARDS.
Keep original public API and runtime behavior; no new dependencies,
authority, source access, producer admission, gate/configuration changes,
deployment or change to historical #155.

## Bounded remediation

The cumulative audit found a formatting violation in the changed
RetirementPublication import and a new static type-dependency strongly
connected component centered on the controller. Internal evidence and
retained-chat collaborators import the RerankPort type from their composing
facade; the graph owner and retained session store also import existing
neutral contracts through that facade. Although these are erased type
dependencies, the inverted source dependency makes independent evolution
unnecessarily coupled and contradicts GC-00's dependency direction.

Reuse optional-evidence-contracts as the direct owner of RerankPort,
controller-result for ApiResult and retained-chat-contracts for opaque
session/history types. Keep the existing public type re-export in controller;
no change to any type's structure, runtime imports, operations, authority,
callbacks, storage, lifecycle or public wire contract. Normalize the
RetirementPublication import with the pinned formatter. Do not reformat
unrelated historical lines or introduce another abstraction/file.

## Exit

Recompute both normalized AST snapshots and distinguish static type edges
from actual runtime dependency cycles. Inspect residual composition ports,
one source/retirement/publication/credential authority, generation ownership,
reader scope/drain, optional profile isolation, and producer legacy
disposition. Explain any retained oversized component and rejected split
with evidence; do not grant blanket exceptions.

Run exact-base and cumulative quality checks, typecheck, complete Node and
Python regression, build, licenses, isolated package verification/tests,
Publication Guard and all applicable CI. Review complete pinned candidate
diff and cumulative architecture separately from author validation.
Protected squash merge, tree verification and four post-merge workflows
must succeed before issue closure. Record actual measurements, limitations
and independent findings, not predicted acceptance. No operational product
release or real Vault claim follows from GC-06.

## Cumulative author audit (candidate evidence, pending independent acceptance)

The pinned Prettier configuration (config/quality/prettier.json), normalized
TypeScript AST spans, and repository-wide quality ratchet were applied to the
original and accepted revisions; final candidate TS counts were recomputed.
Static graph counts resolve relative imports/re-exports to tracked TS modules.
Explicit type-only declarations/specifiers are excluded from the runtime-edge
graph; this is static source analysis, not a dynamic module-loader trace.

| Measure | GC-00 | Accepted base | GC-06 candidate |
|---|---:|---:|---:|
| Runtime TS normalized lines | 40470 | 48628 | 48626 |
| Runtime TS files | 151 | 246 | 246 |
| TS classes | 73 | 118 | 118 |
| Classes >500 / >250 | 7 / 22 | 3 / 24 | 3 / 24 |
| Class methods >60 / total | 77 / 755 | 40 / 1261 | 40 / 1261 |
| Runtime TS files >500 | 15 | 11 | 11 |
| Distinct resolved static edges | 700 | 1330 | 1327 |
| Distinct resolved value edges | 520 | 804 | 804 |
| Nontrivial static SCC sizes (incl. type edges) | 20,5 | 22,20,6 | 22,6 |
| Nontrivial value-edge SCCs | 0 | 0 | 0 |
| Repository lint diagnostics | 380 | 318 | 318 |
| Clone pairs | 340 | 325 | 325 |
| Oversized tracked quality files | 29 | 25 | 25 |
| Unformatted tracked quality files | 6 | 6 | 6 |

The seven original classes total 10515 -> 4051 normalized lines (-61.5%).
The 20-module controller-centered type SCC disappears; remaining SCCs are
expanded pre-existing contract groups (source/attachment/config/advanced
and policy/engine), not runtime import cycles. Do not equate fewer lines
with lower global complexity: 95 additional runtime TS files, 45 additional
classes, 506 additional methods and 284 additional value edges constitute
a material coordination and navigation cost. Much of the growth represents
operation-specific contracts, explicit composition, fencing, and settlement;
not all growth is intrinsically beneficial. New small wrappers should be
consolidated with their owner when a functional change exposes duplicate
responsibility; do not introduce general-purpose registries or mutable contexts.
The normalized audit's clone count covers tests and scripts too; 19 pairs
are within runtime TS. In particular navigation and reader physical-drain
counters are analogous but track different physical operations and lifetimes;
merging them would conflate UI navigation and authenticated file I/O.

### Specific residual dispositions (author proposals, not waivers)

| Original class | GC-00 -> candidate | Responsibility and alternative |
|---|---:|---|
| SearchController | 4028 -> 1143 | Composition/public API and cross-channel admission; BasicRequestOwner, scoped chat/retained session, graph and optional role owners retain operation-specific state. SourceAuthority owns revision/seal/drains, RetirementPinLedger owns pins and fault state, SharedRetirementTransaction owns common transition, RetirementPublication owns reservation/cut; executor/workflow coordinate these rather than replicate ledgers. Numerous forwarding methods and callback ports are a maintenance cost. Keep exact authority and the explicit root instead of introducing a context object, generic mediator or additional admission owner. |
| SyntheticEvidencePlugin | 1827 -> 826 | Obsidian composition root, native registration, host settings transaction and unload ordering. Native lifecycle/standalone/dense/Advanced owners handle their own work; one credential authority and policy gate, explicit barrier/handoff and revocation before disposal. Keep direct wiring and lifecycle ordering; a second plugin facade or generic service locator adds indirection and hides dependencies. |
| StandaloneEngine | 1678 -> 400 | One verified provider/store binding, generation reconciliation state, engine lifecycle, hard-scope signal, graph and local read settlement. Query/extraction/attachment/policy execution delegated. Constructor is 66 normalized lines due to typed wiring and identity validation; factory extraction would only move code and risk splitting scope/settlement. |
| NewMaterialTracker | 944 -> 642 | One exact lifecycle map, context/epoch, event sequence, baseline/admission/restoration and durable anchor/signal. Legacy creation evidence has no durable admission authority; mutation fences prevent mixing. NativeLifecycleHost.start refuses when effectivePolicy selected, host-source-events also guards legacy routes; legacy marking is compatibility-only, not a dependency of core search. Keep fail-closed paths and historical proofs; do not introduce a second tracker or activate dormant admission. |
| ApiDenseHost | 737 -> 390 | Optional dense operation owner: revision, one-shot prepared binding, active/abort, source-retirement retry identity, store/indexer/searcher. DensePolicyAttemptOwner handles policy attempt; confirmation rechecks scope and original before dispatch; close waits physical settlement and gate drain. Separate actual storage authority from preview without splitting the paired attempt/revocation lifecycle. |
| ChatView | 698 -> 375 | One view, DOM mount/unmount, current scope and transcript presentation; ChatViewSession owns view-session/turn lifecycle and ChatTurnPresentation owns staged turn UI; controller owns retained history/operations. Keep guarded observer and cancellation, not a second view controller or independent session store. |
| BoundedVaultReader | 603 -> 275 | Single authenticated root/device/inode, hard-scope lease and physical I/O accounting. Private descriptor transaction and proof projections are not new authorities; scope checks before/after asynchronous read, descriptor/root verification and drain remain paired. Splitting the physical lease from the reader adds risk without a separate reason to change. |

Proposed classification: ACCEPTABLE RESIDUAL for each of the above specific
remaining sizes, subject to independent review of actual ownership and
failure paths. REJECTED REFACTORING for artificial constructor factories,
facade relocation and shared mutable context. REQUIRED for the new
controller-centered type dependency and cumulative changed-line formatter
finding; both remediated in this candidate. No confirmed material runtime
blocker found by this bounded author audit; that is not an independent
absence-of-defects finding. DEFERRED for broader legacy producer retirement,
pre-existing type SCCs, historical clones/complexity and product/profile
convergence. Existing Advanced/Dense coexistence fences remain in force;
canonical producer-independent extraction/artifact reuse is a separate
ROADMAP/ADR-0023–0027 product obligation, not established by this refactor.
OKI owns acquisition, curation, enrichment and publication; OKS owns verified
read access, freshness and retrieval. No producer functionality moved or
admitted in GC-06.

### Author validation

- Exact-base and cumulative pinned code_quality.py --audit: PASS, zero
  failures; cumulative diagnostic/clone/size counts above, unchanged from
  accepted base after remediation. No new suppressions, dependencies,
  quality settings or workflows changed.
- Full local Node regression: 1615 total, 1608 passed, 7 skipped, 0 failed.
  Python regression: 209 total, 203 passed, 6 skipped, 0 failed.
- typecheck, licenses, build, isolated Standalone pack and verify: PASS;
  package tests: 17 passed, 0 failed. These runs precede the final type-only
  import formatting correction. All 16 changed TS files have identical
  esbuild ES2022 ESM output (minifyWhitespace, legalComments none) against
  the accepted base; final exact-source ratchet passed after correction.
- No real Vault, installed plugin, runtime provider, main or #155 touched.
  These synthetic regression results do not prove product release readiness.
- Final review must independently inspect all seven residuals, the candidate
  diff and the cumulative changes, including hard scope/source/provenance,
  credential/consent/revocation, resource bounds, negative lifecycle tests,
  generation/publication/recovery and legacy isolation. Remaining independent
  review, required CI, Publication Guard, merge and post-merge evidence are
  recorded in the PR and issue; do not infer acceptance from this report.

## Next product work after independently accepted closure

Follow ROADMAP and ADR-0027 PRACTICAL_MVP_FIRST: verified offline occurrence
and metadata search on Markdown/PDF/DOCX through one authoritative pipeline,
accurate source locators, measured relevance/performance and bounded assistant
integration; assess optional immutable OKI extraction reuse without mandatory
producer availability. Conditional AI/graph profiles follow their own gates.
Prefer changes to touched modules rather than a new broad refactoring phase.
