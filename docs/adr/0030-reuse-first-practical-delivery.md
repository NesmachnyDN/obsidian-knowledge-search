# ADR-0030 — Reuse-first practical MVP delivery

**State:** Maintainer-authorized direction 2026-12-07; independent DOCS_ONLY acceptance required. Refines ADR-0023/0024/0027/0028/0029, P1.5 and 06G.1/06G.2; #108/#167. No runtime, release or production-Vault acceptance.

## Decision

Deliver usable vertical increments rather than research infrastructure. The default installation must search the eight practical native-text formats using the existing canonical pipeline without separately installed runtimes, AI or network. Reuse existing code and methods before adapting or adding any. A new physical parser is justified only by a specific unsupported format, incompatibility with zero-setup delivery, or demonstrated functional/security gap. A runtime-language port is not permission to redesign shared processing, persistence or retrieval.

One active extraction route per authorized current attachment, one source/version/scope authority, one canonical evidence and lexical generation, one retrieval and navigation API. UI and CLI consume the same engine. Optional Python/Docling compatibility may remain explicitly selected for an applicable existing installation or separately accepted capability; never silently run both routes, union their evidence or fall back on failure. Different formats can have different admitted physical adapters, but not separate orchestration, queues, caches, indexers, search APIs or source stores. Existing Markdown parsing and optional AI coexistence restrictions remain. Keep migration staged, authenticated and reversible under ADR-0029; no automatic deletion of legacy code or historic evidence.

## Reuse inventory and boundary (baseline 2026-12-07)

| Existing responsibility / code owner | Required disposition |
|---|---|
| Source identity, verified reads, hard scope and retirement: existing BoundedVaultReader, trusted source functions and host lifecycle | Reuse unchanged where possible. No second source discovery or authorization layer. |
| Host startup and worker: standalone-host-startup.ts, worker.ts, worker-entry.ts, embedded build asset | Extend the existing bounded worker protocol/lifecycle for attachment jobs; preserve Markdown isolation and responsiveness. Do not start a parallel attachment runtime or new job scheduler. |
| Route identity and extraction: document-formats.ts, text-encoding-policy.ts, AttachmentBinding, createBoundAttachmentPort, AttachmentExtractor | Extend existing closed registry and immutable binding. Reuse exact profile/digest/options/build/runtime identities and source revision fences. One host-selected binding per active source; no duplicate port/cache per format. |
| Validated response, projection and cache: ExtractionReply, parseExtractionFrame, attachmentDocument, AttachmentExtractionCache, attachment-cache-storage.ts | Reuse the common contracts, validation and storage. Extract and consolidate genuinely reusable mapping from existing code if needed; no production import of benchmark code, duplicate source-only projector or alternative cache schema without separate justification. |
| Generation, reconciliation, search, Properties, linked cards and navigation: existing StandaloneEngine, GenerationStore, reconciliation and retrieval modules | Use as-is or repair the existing owner. No second index, retrieval path, post-processing pipeline or CLI engine. |
| TXT/CSV: native-text/{decoder,csv,txt,parser,limits}.ts from #269; declaration resolver | Already implemented pure candidate methods; connect them to the existing worker and binding. Do not implement another decoder, CSV state machine or text traversal. Qualify against existing frozen cases; add only missing product-path tests. |
| XLSX/PPTX: engine/practical_xlsx.py, practical_pptx.py, practical_ooxml.py, practical_common.py | Existing traversal/evidence semantics and security tests are the reference. Reuse/adapt compatible components; share bounded ZIP/XML and Office helpers across formats. Port only necessary Python-specific physical reading/mapping into the bundled environment, not Evidence/cache/index/worker infrastructure a second time. |
| DOCX/PDF: engine/extraction.py, document_extraction.py, native_document.py and existing Docling profiles | Assess actual existing extraction and locator helpers and already authorized maintained readers first. Preserve native paragraph/table/page provenance and explicit partial coverage. Choose the smallest compatible reader, with exact dependency/license/security admission; do not hand-roll a PDF engine or ZIP/XML library when a suitable reviewed reader exists. |
| ArchiMate: engine/practical_archimate.py and common XML/evidence helpers | Reuse existing model traversal and authored IDs/relations; adapt only language/runtime-specific parsing, using the same admitted bounded XML facilities as other formats. No inferred graph facts or separate graph/index. |

This inventory is a starting point, not evidence that every method can be called across runtimes unchanged. Python code cannot execute inside an ordinary browser Worker without another runtime. Reuse behavior, tests, mapping, data contracts and directly reusable source/library primitives; when a language port is necessary, record the old and new symbols, their responsibility, why direct reuse is impossible, and explicit migration/retirement disposition. Keep one implementation owner for each shared responsibility within the selected runtime. Historical Python adapters may be retained for explicit compatibility, not as a second active default pipeline. Do not delete code or change legacy defaults to force migration.

Before every implementation PR, identify existing methods and call sites (including tests), reuse vs narrow adaptation vs replacement, and which route remains active. A new generic helper or owner requires a concrete gap and justification. Independent review checks actual call graph, duplication of responsibility, gate evidence and legacy disposition, not just textual clone metrics. If an implementation duplicates a capable existing owner, stop and consolidate before proceeding. No changes to quality-checker rules.

## Proportionate evidence and delivery

For the practical bundled native-text routes only, this decision supersedes the mandatory repeated head-to-head candidate comparison sequence in ADR-0028 Delivery sequence, ADR-0029 gates 2–4 and the historical 06G.1a pilot procedure. Preserve every frozen oracle, earlier result, actual resource bound, correctness/security threshold and format/platform gate. Reuse existing frozen cases for direct qualification of the selected implementation through the real worker, common pipeline, canonical content and locators, scope/Properties/navigation and lifecycle. Freeze additional judgments before execution only when a necessary coverage gap is found. Record observed cold and warm cost, peak resources, dependency/bundle footprint and failure recovery; repeat as required to establish reliable resource/scale evidence. Do not mandate five runs per candidate/fixture or a Python baseline for every bundled adapter. Additional comparative experiments need a named unresolved architecture/dependency choice or concrete regression, with a predeclared small evidence plan. No comparison across different coverage as parity, no altered acceptance after observing results.

No relaxation of 100% required clean exact tokens/locators, zero hard-negative false hits, no unauthorized access/egress/writes, explicit missing coverage, existing resource bounds, supported platform qualification, migration/rollback, OCR thresholds or Gate A/C. Actual runtime identity, dependency admission, bounded off-UI-thread processing, clean-install and realistic corpus/workflow evidence remain required. Full-profile and optional heavy processing retain their applicable evidence requirements. Preserve SDD bounded implementation, exact-base quality, independent exact-HEAD review and CI. A parser-only unit pass does not establish operational support.

Deliver within P1.5 (no renumbering):
1. TXT/CSV usable vertical: reuse #269, extend existing worker and host binding, direct qualification on existing 34 encoding scenarios and 15 CSV cases; explicitly handle declared encoding, stale authority, partial/failure, safe compatibility transition and rollback. Demonstrate actual search in an isolated supported Obsidian install, no Python or AI dependency. If explicit legacy declaration UI needs a separate bounded slice, keep scope/status truthful and complete it before claiming that capability.
2. Office native text: reuse existing OOXML traversal/contracts, shared archive/XML facilities, deliver DOCX/XLSX/PPTX verticals individually; confirm real content-only search, authentic locations, safe rejection and explicit unsupported images/structures.
3. ArchiMate: reuse XML/model traversal and explicit native IDs/relations.
4. Native-text PDF: use the smallest admitted compatible maintained reader, preserve page provenance, separate scans/OCR. Pull earlier if it is the actual blocking usable workflow; do not defer any required practical format from final acceptance.
5. Cumulative clean Linux Obsidian install/update/rollback/removal, all eight format gates, realistic corpus/assistant workflow metrics per ADR-0027/0028, then separately authorized operational adoption. Optional AI/provider work normally follows, subject to the operational scheduling refinement below.

Prior #265–269 evidence and code remain. The unfinished comparison branch is deferred, not a prerequisite or a deliverable; preserve it unmerged and do not execute its 340-trial matrix as routine work. Reuse only specifically valuable tested pieces under a subsequent bounded product contract; do not merge experimental infrastructure wholesale. Track its disposition in #108/#167, not a duplicate execution ledger. No active runtime change, source mutation, dependency installation, production rollout or release/main promotion follows from this ADR.

## Operational AI scheduling refinement

Maintainer direction 2026-12-07, pending independent DOCS_ONLY acceptance.
See [#167 operational profile checkpoint](https://github.com/NesmachnyDN/obsidian-knowledge-search/issues/167#issuecomment-7470941920).
This changes scheduling only. The next user-visible outcome is an optional
operational AI profile on the already admitted extraction/retrieval routes:
API-backed document/query embeddings, dense and hybrid search, bounded
reranking, source-grounded scoped chat, incremental indexing and reusable
local and optional portable embedding artifacts. The owner-selected deployment
may use cloud APIs for all three roles; local API profiles remain alternatives.
Provider/model choices and secrets remain deployment-specific, not core defaults.
Autonomous offline lexical
and Properties search remains independently usable. Retain all eight formats
and clean-install obligations for full P1.5 acceptance; defer only work that
is not a prerequisite of the claimed operational vertical. Do not relabel a
partial document corpus as complete or close unfinished format issues.

Use existing execution owners and issues, not an additional pipeline or
backlog. Prioritize eligible bounded slices in this dependency order:

1. Reconcile current Basic/source coverage and source authority; preserve
   scope and all-route freshness. Resolve provider-role and read-only
   processing-policy admission (#78/#79) and curated corpus restrictions
   (#136/#137) before any affected automatic processing or activation.
2. Qualify actual role-specific API adapters (#58/#57/#70) over fixed
   synthetic data first. Reuse shared bounded transport and exact disclosure
   operations; separate wire model identity from validated compatibility
   identity without weakening existing revision checks. Require independently
   accepted endpoint/TLS, credential, policy, budget and response validation.
   Scoped lexical generation can be qualified independently of dense/rerank.
3. Independently accept the bounded scale design (#124) and incremental
   lifecycle (#67) before replacing pilot caps or claiming larger coverage.
   Extend the existing canonical chunk/evidence owners and dense generation
   lifecycle, not another indexer. Keep one active compatible dense space,
   atomic staging, bounded batching, checkpoints, freshness and recovery.
4. Implement compatible local document-vector reuse and the independently
   reviewed OKS-06C portable artifact contract (#46/#59; CAP-12,
   ADR-0010/0011/0013).
   Use a separate opt-in transport and existing artifact/index owners; do
   not sync live databases, omit authentication/manifest validation, or
   equate a missing expected artifact with permission for paid inference.
5. Qualify the combined search and scoped chat vertical in the packaged host
   and the authorized operating scope. Prove real independent lexical/dense
   legs, RRF, actual reranking, valid citations, reuse without duplicate
   document inference, recovery, cost control and confidentiality. Apply
   each claimed Gate B and format/platform Gate C, resource/rollback and
   deployment prerequisites. No operational readiness from configuration
   or a synthetic test alone. Resume deferred P1.5 format work afterwards.

Each entry remains subject to its existing controlling contract, dependencies
and SDD review before implementation where required; this is not an aggregate
phase exception. Maintain exact-base quality, independent exact-HEAD review
and post-merge CI. No default provider or model, production egress, paid
requests, source writes, permission expansion or cache publication is
authorized by this scheduling refinement. No changes to normative CAP/AC,
security, quality or release acceptance.
