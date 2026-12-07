# Architecture

Status: target API-first AI architecture under product-owner ADR-0015 rebaseline (repository review pending), preserving ADR-0006/0008 Standalone invariants. The Standalone native Markdown lexical core (PR #11) and UI/controller/navigation/settings/API integration (PR #12) are merged into develop. OKS-05 is the separate cumulative MVP acceptance stage; the Python reference retrieval remains experimental and is not an installed advanced profile.

## Standalone consumer boundary (ADR-0023)

OKS reads the authoritative Vault, creates only derived search data and performs retrieval/RAG; external intake and domain knowledge lifecycle remain outside. A producer may coexist but is never required. An optional versioned local extraction provider resolves a verified current cache, explicitly admitted compatible immutable artifact, or standalone extractor; otherwise typed partial/unavailable. Validate exact bytes, identity, schema/profile, locators, coverage, limits and current owners/scope/policy; no hash-only trust, external parsing or shared mutable index. Canonical pipeline: Original → Verified Extraction → ParsedDocument → Chunk → Lexical/Dense Index → Retrieval → Optional Reranking → EvidenceHit → RAG. Current Advanced/Dense host exclusion is retained until shared-generation and authority coexistence tests pass. See [ADR-0023](adr/0023-standalone-consumer-reuse.md).

## Search-first architecture principles (ADR-0024)

Apply the nine principles and guardrails in [ADR-0024](adr/0024-search-first-minimum-complexity.md). Separate source/version authority, operation lifetimes, index generation and provider admission without duplicating authority. Maintain cohesive extraction, retrieval, presentation and optional AI boundaries; justify cross-profile coordination by actual requirements. Search artifacts and necessary operational state are private derivatives, never a competing knowledge base. Evaluate legacy dependencies and repeated systemic findings before adding more coordination logic; simplification must preserve all safety invariants and applicable acceptance gates.

## Practical MVP sequencing (ADR-0027)

The bounded native-text checkpoint is followed by measured scale, XLSX/PPTX/ArchiMate/CSV/TXT adapters and a local CLI through the same canonical retrieval API. No secondary search engine, remote parser, generic execution endpoint or mandatory AI dependency. Resource and coverage gates are per admitted route; scan OCR and other format families remain separately gated. Preserve the autonomous core and all source/evidence authority. See [ADR-0027](adr/0027-practical-mvp-first.md).

## Zero-setup practical delivery (ADR-0028)

One ordinary plugin installation supplies autonomous native-text search for the eight practical formats, without user-managed runtimes or AI. Prefer build-time bundled static worker code and reviewed lightweight local parser adapters behind the existing attachment, extraction/cache and lexical generation contracts; compare exact safety, coverage and footprint before dependency selection. Preserve historical Gate A and per-format/platform acceptance, optional heavy processing and verified migration. Per-role API adapters own provider wire identity and capabilities; model selection and optional presets do not couple the core to a specific model. See [ADR-0028](adr/0028-zero-setup-practical-search.md).

**Reuse-first implementation boundary:** [ADR-0030](adr/0030-reuse-first-practical-delivery.md) requires reuse of existing source authority, worker lifecycle, AttachmentBinding/AttachmentPort, validated projection, extraction cache, generation and search/navigation. Only format-specific physical extraction is adapted where necessary; one active route per source and no parallel processing infrastructure. The [operational AI scheduling refinement](adr/0030-reuse-first-practical-delivery.md#operational-ai-scheduling-refinement) permits prioritized bounded AI work over already admitted routes; it preserves full P1.5 and all per-claim gates and does not change runtime authority.

## Logical components and deployment profiles

The **independent Gate A core** contains only Obsidian and the installed plugin; ADR-0028 extends practical delivery with bundled attachment readers:

```text
Obsidian authoritative Vault / Properties / MetadataCache / links
    -> plugin adapter, search UI and capability/status controller
    -> plugin-bundled native TS/JS search core (separate browser Web Worker for Markdown parsing)
        -> Markdown canonical extraction -> lexical derived index
        -> typed metadata/scope filter -> original-source evidence and navigation
    -> host-private Linux XDG-data versioned immutable index (ADR-0008, accepted)
```

No Python, Node installation, Ollama, Docling, Docker, separate server or manual model installation is required from the user. Obsidian desktop may expose Node/Electron APIs inside its process; these **do not** imply a separately installed interpreter. Avoid heavyweight work on the UI thread; validate worker APIs and cooperative bounded scheduling in an isolated Obsidian PoC. The OKS-04A TS plugin has a native lexical core that initializes after Obsidian layout readiness and does **not** require the legacy manually invoked Python synthetic probe. OKS-04B merged a public ItemView, commands/settings, versioned API and freshly verified source navigation over this same core; its feature merge is not a substitute for OKS-05 clean-install and MVP acceptance.

**Advanced extraction beyond the practical native-text MVP is optional**, preserving the existing opt-in verified local Docling/OCR worker path if needed; the practical routes must be included in the normal installation under ADR-0028. **AI search is API-provider driven**, with separately configured embedding, rerank and LLM roles; each API can be local or cloud-hosted. No local model weights or heavy runtime are mandatory for baseline search. A local API is offline-capable only when verified in a no-route environment; a cloud API requires network and scoped authorization. Disabling/losing either never disables Standalone. No implicit cloud egress, service discovery, runtime download or unconfigured listener.

Python-based extraction/chunking/SQLite/FTS5 and cgroup supervision already exist as bounded reference experiments. They remain candidates for the optional backend and retrieval benchmark in OKS-03A/B, not a mandatory plugin runtime. A future backend adapter converts through the **same** canonical source/chunk/evidence semantics, with an independently tested versioned wire contract; the prior `v1` fixture probe envelope is unaffected.

## API-first AI topology and index ownership

```text
Authoritative Obsidian Vault + Properties / links
  |-- Standalone offline text-occurrence + typed metadata / source navigation
  |     `-- one local, durable lexical/metadata generation (no API required)
  |
  `-- optional advanced extraction and canonical source/chunk pipeline
        `-- provider adapters (explicit opt-in, independently configured)
              |-- Embedding API: local service OR authorized cloud
              |     `-- one locally stored active model-bound dense generation
              |           `-- genuine hybrid fusion with local lexical leg (RRF)
              |-- Reranker API: local service OR authorized cloud (no vector index)
              `-- LLM/RAG API: local service OR authorized cloud (optional)
```

One active embedding model and dense index are permitted per Vault/profile. Store model/revision, dimensions, normalization, model-specific query/document instructions, tokenizer/serialization, provider adapter identity, source digests and generation version in the compatibility manifest. For model changes, rebuild fully into **temporary staging**, verify and atomically activate, then discard the prior dense generation; never mix model spaces or retain every candidate's index. Model/reranker/LLM selection is not coupled. The baseline typed Properties/occurrence index remains available during provisioning, timeout, rate limits, provider outage, migration or full AI disablement. Reconcile queued source changes when the AI endpoint becomes ready without stale-hit exposure.

API adapters require explicit endpoint allowlisting, TLS/authentication where applicable, secret storage, scoped classification-aware consent, minimal authorized excerpt disclosure, cancellation/deadline/retry/backoff, rate/cost limits, diagnostics redaction and typed provider errors. Local API does not imply permission to access every Vault source; cloud is disabled by default and never authorized merely by storing API credentials. Canonical source/evidence semantics are provider-neutral. Refer to [ADR-0015](adr/0015-api-first-ai-optional-dense.md), [evaluation plan](AI-PROVIDER-EVALUATION.md) and [security](../SECURITY.md).

## Data and contracts

- Source: vault-relative canonical path, hash, type, scope and metadata. Track rename/delete and changed hash.
- ParsedBlock: source identity, block type, text, order, heading hierarchy, page/table/row/cell provenance where available, extraction diagnostics.
- Chunk: deterministic ID derived from source version + ordered original spans + pipeline/profile version; exact original spans, contextual embedding text, real token count, locator and failure/coverage metadata.
- Index manifest: schema, parser/OCR/chunker/serialization/model/tokenizer/backend identity, source hashes, committed generation and readiness. Incompatible embedding spaces never mix. Source files are never modified by indexing.
- EvidenceHit: source reference, source hash, exact excerpt, original locator, rank, scores by leg, diagnostics; optional derived context explicitly distinguished from source evidence.
- Request/response: protocol version, request ID, bounded query/scope/filter/limit, cancellation and typed error; health, search, reconcile, pause/resume/cancel and status. Define JSON Schema and contract tests before freezing wire format.

## Optional scoped conversational generation (OKS-06H)

Use the native Obsidian chat view as an adapter to a bounded conversation coordinator, not a second search engine. The coordinator reuses the existing provider-role configuration, canonical retrieval, evidence verification and disclosure authority. The generation role is independently configurable (endpoint URL, supported API adapter, model and private credential reference); chat links to that settings surface. Endpoint/model or authority changes invalidate affected in-flight requests and incompatible conversational context. No separate local LLM installation, vector index, graph store or cloud-hosted knowledge base is implied.

For every turn, bind an explicit Vault-wide or Selected-material scope to the current Vault, eligible source identities/versions, selected ranges or filters and active provider/consent generation. Resolve selection locally; intersect with allowed scope and authorization before retrieving, expanding, constructing bounded context/history and disclosing it. Verify the same authority and source freshness before dispatch and before publishing the response/citations, including asynchronous callbacks; cancel/fence results after scope, provider, consent, source or lifecycle changes. A user-selected folder/filter is a visible restriction, never permission to disclose; empty/invalid scope cannot become unrestricted. Use only current source-backed evidence and a bounded authorized conversation context; untrusted source text must not grant tool access or alter policy. No raw full-Vault export. Generated text is derived, not authoritative; citations resolve through canonical source navigation. Keep conversation state ephemeral by default until a separately reviewed persistence design; never silently carry context across incompatible scopes or Vaults.

The 06H.1 design is specified in [ADR-0018](adr/0018-scoped-conversation-authority.md) and the [bounded execution contract](prompts/OKS-06H.md): one host authority, explicit scope snapshots, per-turn disclosure and ephemeral bounded history. 06H.2 implements against independently accepted dependencies; 06H.3 proves both scopes and failure paths on claimed hosts/APIs without requiring dense/hybrid, reranking or graph expansion. Existing autonomous basic search remains independent (Gate A); chat is conditional B-Generation under CAP-11 and [SPEC](SPEC.md).

## Optional source-aware graph projection

[ADR-0020](adr/0020-source-aware-graph-projection.md) binds the graph to the existing authenticated Standalone lexical generation and an explicitly configured versioned mapping. Derived nodes and authored directed edges carry canonical original identity/version/locator; navigation-only links do not imply facts. One rebuildable in-memory projection initially, no separate graph database or writer. Graph use requires fresh exact source set, complete resolution, explicit scope and bounded traversal; use the existing host/evidence/processing authority for any downstream role. 06B.2 implements local projection, 06B.3 explicit context expansion, 06B.4 measured independent acceptance. Basic search and all existing role/format gates stay independent.

## Readiness, algorithm identity and compatibility

An observable feature matrix distinguishes `lexical`, `dense`, and `hybrid` requests and executed modes; leg readiness and errors are not implicit. Standalone defaults to lexical. Hybrid is valid only when independently ready lexical and real dense legs both run and deterministic rank fusion completes against one compatible source/index generation. An unavailable dense leg returns a typed error, **not** a disguised lexical result. Readiness progresses through disabled/unavailable/provisioning/initializing/ready/degraded/failed; failed advanced provisioning does not invalidate the standalone index.

Use shared versioned, language-neutral contracts for source identity (vault-relative path/hash), extraction status, typed Properties and resolvable wiki-links, canonical blocks with original anchors, source slices and deterministic chunks, tokenizer/serialization identity, and evidence ranks/scores/diagnostics. Source-backed text is distinct from contextual embedding strings. For Markdown retain verifiable byte/line/character spans; binary formats use verified item/page/table/geometry anchors, never guessed file byte positions. Python structures in `engine/document.py` and `engine/chunking.py` are the current semantic reference. The [portable contract draft](../contracts/portable-model.md) records common semantics; a separate production schema/parity fixture gate precedes JS runtime adaptation; do not create a second incompatible evidence model.

Standalone index persistence must be local, vault-isolated, transactional/recoverable and safe on reinstall/uninstall; candidate IndexedDB or plugin-managed bounded storage requires crash/quota/Obsidian lifecycle proof. Existing Python SQLite transactions prove only its optional backend path. Publish generation+source hashes atomically or prove equivalent visibility; verify current source before showing hits and suppress stale/deleted/renamed evidence, even between event processing and reconciliation. ADR-0008 accepts a plugin-managed Linux XDG application-data index outside the Vault: immutable generation blobs, atomic fsync+rename publication, previous-generation rollback, versioned identity and runtime source verification. ADR-0008 acceptance is tied to the independently reviewed and merged PR #11 (`a8ad950…`), not a general-purpose storage/release approval.

## Technology candidates

Docling native document hierarchy and HybridChunker for PDF/DOCX; lightweight Markdown parser with Obsidian-compatible boundaries; explicitly provisioned Russian/English OCR. Compare actual **local or cloud embedding APIs** with explicit provider/model IDs, tokenizer/instruction identity and no silent truncation. BGE-M3 remains the historical local experiment baseline; Qwen3-Embedding-0.6B and other model candidates require controlled RU/EN benchmarks and live API availability checks. Sparse/multi-vector only if justified. SQLite FTS5 with Russian exact-ID/tokenization tests is a **Python backend** lexical candidate; plugin-native lexical index now has a bounded Unicode/identifier tokenizer, original-block retrieval and host-private storage prototype tested against frozen corpus v1; the exact algorithm is deliberately not Python FTS5 BM25. Compare embedded vector backends (e.g. exact NumPy baseline, sqlite-vec or embedded ANN) before committing. Do not copy a server-dependent storage stack. RRF remains the initial hybrid fusion strategy. Compare optional Qwen3-Reranker-0.6B and BGE-reranker-v2-m3 through independently configured API adapters; there is no accepted production winner until a controlled benchmark.

## Operational and trust boundaries

Desktop-only first. Standalone native search owns its local processing and index, with no child process or listener requirement. The existing child-process stdio proof pertains to an optional Python backend only; authenticate any optional loopback API and require explicit user enablement. Bundled advanced workers need plugin-controlled lifecycle, permissions, verified artifacts and no manual dependency installation. No open network listener or outbound AI connection by default. Cloud AI requires explicit classification-aware opt-in, credentials distinct from S3 keys, endpoint restrictions and approval of data processing; existing opt-in local stdio is not a cloud transport. No auto-download or shell execution on untrusted document input. Redact diagnostics by default. Restrict file access to scoped roots; validate paths and symlinks in both layers. Do not include confidential content in development artifacts.

Bound queue, use a single heavy job at a time initially, enforce process-level limits and monitor memory/disk, stop or pause on pressure, keep search responsive. Avoid simultaneous full parser/embedding/reranker residency when possible. Persist transactional checkpoints, stage generation before activation, cancel safely and reconcile on startup. No source files removed on uninstall or rebuild. On errors keep last consistent index with explicit staleness or suppress affected hits.

## First vertical and experiment ordering

Use the bounded synthetic evidence probe in ADR-0002 and the OKS-01A execution contract to validate the plugin/process boundary without an index or ML dependency. Prototype single-shot stdio first; measure production IPC independently in OKS-01B. Before arbitrary-source processing, validate stronger filesystem and resource controls. Adopt native parser structure through an independent canonical mapping rather than reconstructing all hierarchy from flattened Markdown. Separate the candidate tokenizer-only validation/provisioning gate from full embedding runtime validation; count the exact contextualized input, including special tokens, and never infer compatibility from vector dimension alone. No prior application code or runtime dependency is required.

## Local document ingestion and derived caches (proposed ADR-0011)

Advanced PDF/DOCX and RU/EN OCR extraction is **local Docling/Tesseract only**. Cloud Docling, Docling Serve deployments, remote OCR, and implicit cloud parsing fallback are excluded. A future optional cache will retain parsed native structure and locators in a host-private, versioned `ParsedDocument` extraction cache, keyed by actual source bytes and exact extractor/layout/OCR configuration and artifacts. A compatible cache hit avoids rerunning Docling after re-chunking, re-embedding, index repair/rebuild, restart or rename; current source hashes/scope and locators must still be verified. The extraction cache contains source text: **never** export it to any synced folder or cloud by default.

The independent processing layers are:

```text
authoritative Vault -> local Docling/OCR -> private extraction cache (ParsedDocument)
    -> structural chunking / contextual serialization
    -> BGE-M3 document embedding cache (local, optionally portable)
    -> host-private lexical + vector index -> verified EvidenceHits
```

Each stage has a separate versioned identity, invalidation, quotas, checkpoint/recovery and truthful partial/failure semantics. Rebuilding downstream artifacts must not invalidate compatible upstream extraction. Full acceptance is a separate post-MVP OKS-06D slice, not an expansion of in-flight OKS-05C review; see [ADR-0011](adr/0011-local-docling-extraction-cache.md).

## Optional embedding API (proposed ADR-0012)

A configurable embedding API is an **optional** B-Dense candidate. Validate actual model identity, finite output dimensions, normalization, numerical parity and request accounting using synthetic fixtures. Only explicitly consented contextual chunk text may cross the TLS boundary; never raw source files, full parsed artifacts or local databases. Distinct local and remote profiles require separate embeddingSpaceId identities until exact fixed-corpus compatibility is proven. Explicit per-Vault scope consent, private credentials, budget limits, bounded retries and failure diagnostics are mandatory. Cloud failure must not break autonomous basic search. See [ADR-0012](adr/0012-optional-embedding-api.md).

## Post-MVP portable Advanced embedding reuse (proposed ADR-0010)

The first portable-embedding pilot is pinned `BAAI/bge-m3` with 1024-dimensional L2-normalized vectors; ADR-0015 does not mandate this model for any optional API provider. Exact model/tokenizer revision, contextual input serialization and output compatibility must be verified. SQLite is the local Advanced metadata/persistence candidate; `sqlite-vec` is an initial vector backend candidate subject to measured alternatives, not a final production selection. This does not alter the plugin-native Standalone index or its no-extra-dependencies offline default.

An optional future portable cache exports/imports **immutable, content-addressed model/provider-compatible document vectors** via a private configurable S3-compatible adapter, separately authorized and segregated from any source synchronization, never a live shared SQLite/WAL database. Every host builds its own private vector index and validates original source bytes, scope, current source hashes, chunk identities and evidence locators. Shared `PortableVaultId` identifies the logical collection but does not supersede host-private `LocalVaultId` and ADR-0008 root authentication. Independent source and artifact delivery is eventually consistent only if reconciliation succeeds; there is no dependency on a source sync client. Each authenticated cache generation binds a content manifest of the declared collection and exact source versions/chunk mappings. Receiving vectors before matching local content produces an explicit pending state, not a ready index; event-driven bounded reconciliation and fresh source/authorization checks precede atomic local activation. Missing, changed, deleted, excluded and divergent sources cannot yield stale evidence or silently disappear from claimed coverage. Pending sync alone must not trigger document inference. A prior index can serve only if still valid for the current local snapshot, scope and space; basic search remains independent. See the [OKS-06C acceptance obligations](prompts/OKS-06C.md). Portable exchange (import/export) is disabled by default and independent of all AI roles. Local indexing and retrieval never require S3 credentials, endpoint readiness or network calls to S3. Hot disable or transport switch cancels/fences outstanding work, preserves valid committed local indexes and compatible vectors, and resumes normal authorized local indexing without mandatory rebuild. Transport-specific settings stay in the adapter; artifact compatibility is determined by the verified embedding space, not the storage vendor. Embeddings and hashes are potentially sensitive. A compatible query encoder is still required per host for new dense searches. Delivery is separately gated as optional OKS-06C after MVP; see [ADR-0010](adr/0010-portable-bge-m3-embedding-cache.md).

## Open decisions

Provider API/adapter schemas, access controls, credential storage, cloud data classification, real model availability and benchmarking, multi-OS compatibility, parser/model licenses, advanced packaging and product resource budgets still require prototypes. The old mandatory offline-model Advanced MVP gate is superseded by ADR-0015; ongoing OKS-05D local BGE implementation is not automatically a new release gate. OKS-04A implements a measured Linux Markdown-only lexical prototype with a real bundled browser Web Worker, cooperative generation writer, and disposable Obsidian CLI smoke; the candidate 04B UI builds on that core, while hard worker-memory sandbox and full-capacity guarantees are not claimed. Obsidian policy requires a valid manifest and minimum app version, and desktop-only declaration for Node/Electron; community release packages distribute main.js/manifest.json (and optional styles.css); the installed OKS-04A bundle also requires its bundled standalone-worker.js, and reproducible release-shaped packaging with real clean-install proof is evaluated in OKS-05A (not a public release). These facts do not authorize bundling heavyweight runtimes. See ADR-0006. Linux is the first target. Public community distribution and cross-platform support need separate policy and packaging gates. See ADRs and roadmap.


## Resource and freshness proof obligations

Evaluate enforceable Linux process-tree resource controls (for example delegated cgroup v2) before arbitrary-source or ML workloads. Admission must cover startup peak, descendants, free memory/disk, CPU thread count and cancellation; fail safely if required isolation is unavailable. Keep the UI responsive and prioritize search between bounded background work units. Publish lexical/dense records and manifest as one visible generation, or prove an equivalent atomic commit protocol; on mutation or uncertain freshness, suppress affected hits rather than presenting old evidence as current. Keep typed Properties and resolvable wiki-link metadata in the derived source record; defer graph traversal to a measured optional stage.

## OKS-04B adapter boundaries

`main.ts` owns host events and lifecycle. `search/view.ts` and `search/settings-tab.ts` use public Obsidian APIs; `search/controller.ts` owns bounded/latest-request scheduling, revocation and API v1 validation; `search/settings.ts` and `search/status.ts` validate small settings and sanitize diagnostics; queued field patches prevent lost UI settings updates. `search/navigation.ts` validates fresh raw source bytes and locators, while `search/obsidian-navigation.ts` binds exact TFile identity and public openFile/editor selection. No second parser, ranking algorithm, index, backend or runtime dependency is added. Source events revoke UI and navigation requests before engine reconciliation. Reload waits for the previous writer; unload immediately terminates its worker. See [API/lifecycle contract](standalone-api.md) and [04B validation limits](../benchmarks/standalone/04b-validation.md).

## OKS-05B opt-in execution candidate (not independently accepted)

A bounded `local-stdio` health-only transport prototype is prepared behind **explicit schema-v3 opt-in**, using the previous Python v2 health-only experiment and a TS lifecycle bridge. It remains separate from the standalone lexical controller, storage and default package (ADR-0009). Transport readiness is not algorithm readiness; no model, document or source evidence moves through v2. Historically, 05B required follow-up canonical source/evidence integration; 05C has since merged its versioned source/evidence protocol and advanced extraction. In-flight 05D local BGE/cgroup retrieval is an optional experiment, not a mandatory API-first or Gate A prerequisite. API-provider integration and its conditional acceptance are tracked separately in 05P. Do not treat the 05B health probe as retrieval readiness or production Advanced acceptance.

## Cross-platform core and optional managed document runtime (proposed ADR-0016)

Linux desktop remains the verified reference. Target a single logical plugin and shared canonical retrieval/evidence core with adapters for platform filesystem/scope, hashing, durable storage, scheduling, process/resource supervision, network policy and native UI. Android first, then iOS/iPadOS mobile; Windows/macOS desktop acceptance is separate. Desktop-only imports cannot load on mobile; retain desktop-only manifest until real mobile validation. Mobile core uses supported Obsidian/Web APIs with separately proven local storage and lifecycle; no required native runtime or CLI. No automatic source-text sync/remote parsing.

Core starts without onboarding or downloads. Optional desktop document runtime is a separately versioned, isolated, discoverable Python/Docling/OCR package, provisioned through a compliant one-action mechanism only on explicit request/settings selection. Community Directory plugins cannot install/update dependencies themselves; external provisioning and verified activation boundaries must be reviewed before coding. Preserve scoped resource limits, rollback, source integrity and no implicit egress; AI roles remain independent. See [ADR-0016](adr/0016-platform-portability-managed-runtime.md), CAP-15/16 and OKS-06F.1–06F.5.

## Extensible attachment extraction (proposed ADR-0017)

A versioned allowlisted extractor registry routes verified local source types to reviewed specialized/coverage adapters (Docling, Tika/POI, local OCR and portable text/diagram readers are candidates). Reuse canonical ParsedDocument/Chunk/EvidenceHit, generalized extractor-profile cache identity and incremental source lifecycle. Search actual attachment content through one local lexical path and separately accepted AI roles; expose verified original file plus authorized linked-card context, honest file-level or native locators, and coverage/errors. No preview requirement, source modification, macro/formula execution, untrusted dependency loading, remote parsing or automatic source-text export. CAP-17 and OKS-06G define required desktop format coverage and independent per-format/platform gates. ADR-0011 local privacy and cache invariants remain; ADR-0016 controls managed runtime provisioning and mobile feasibility. See [ADR-0017](adr/0017-extensible-multiformat-extraction.md).

## Prospective note processing authority (ADR-0019)

One shared host-owned policy decision boundary uses the existing canonical verified source/metadata path, explicit admitted provider trust profiles and existing disclosure/grant/transport lifecycle. No second controller, index, policy issuer, credential store or network client. Bind decisions and derived-source provenance to exact policy/source/owner/scope/config/credential revision and payload; revalidate before preview, dispatch and publication. Offline Basic Search is independent. Under ADR-0023, effective rules run locally over current verified originals without requiring intake enrollment or writes; verified absence is distinct from unknown and requires an explicit configured permissive decision. Preserve all original proof and retirement safeguards. Historical marking lifecycle is no longer a prospective prerequisite for read-only effective policy. Mixed/private context requires explicit trusted internal admission or typed denial/explicit re-selection. See [ADR-0019](adr/0019-note-processing-policy.md) and [POLICY contract](prompts/OKS-06H-POLICY.md) for the target; strict historical pilot contracts remain valid and operative until each implementation gate passes.


## Prospective curated semantic corpus (ADR-0022)

[ADR-0022](adr/0022-semantic-corpus-policy.md) adds an independent local automatic-AI corpus eligibility decision using verified original note Properties, configurable deterministic exclusions and attachment ownership. Reuse the canonical source/metadata and host authority, intersect with scope and ADR-0019 processing policy, and bind corpus revision to the existing generation/lease/consent/portable manifest lifecycle. Filter before embedding and every automatic AI retrieval/expansion path, including lexical-only RAG. Preserve offline Basic Search and authorized original navigation; deliberate exact-source context is a separately bounded operation. One active compatible dense index, atomic incremental reconciliation and local exclusion diagnostics; no second index, processing grant, source writes or provider prerequisite. See AC-18 in SPEC.
