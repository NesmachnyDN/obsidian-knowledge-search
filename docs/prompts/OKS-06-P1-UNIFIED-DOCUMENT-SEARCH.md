# OKS-06 P1 — initial unified document search vertical

Status: maintainer-authorized aggregated PHASE_RUN candidate; no acceptance or capability claim. Original pinned base `10efa1cf0135de0b8c1cdddf223944bcccf233fa` (#165); refreshed base `54b8aebe37ddf2c0803b9a1635e0934ff9e566b0` (#168, documentation-only ADR-0027). Authority: AGENTS, SECURITY, SDD, SPEC CAP-01/02/03/06/07/08/09/10/13/17 and applicable AC, ROADMAP P1.1–2, ADR-0011/0017/0023–0027, P0.3 final acceptance, #105/#108/#109/#111/#113. P1.3a scale, P1.3b priority formats, P1.4 CLI, P1.5 operational MVP, scan OCR and #116 full-profile acceptance are separate; do not close their outstanding requirements. #155 remains Draft and unchanged.

## Maintainer-approved delivery refinement (ADR-0027, #168)

The current aggregate candidate #166 closes only the bounded Linux native-text Markdown/PDF/DOCX checkpoint P1.1–P1.2. Scan/image OCR remains unavailable and explicitly outside this delivery; do not claim full PDF or desktop document-profile acceptance. The frozen scan experiments and their failed quality/security disposition remain unchanged; no threshold is waived and no unadmitted OCR processing of real documents is permitted. Preserve typed partial/empty/error coverage and explicit scan unavailability. Keep scale, additional formats, CLI and operational installation/real-source acceptance open. The existing pilot limits remain in force in this checkpoint.

A docs-only base refresh does not change the prior executable candidate. Rebuild and compare package hashes against the reviewed native-text head, rerun applicable CI and host validation, and obtain an independent exact-HEAD full-diff review against the refreshed develop before merge. No self-approval or acceptance transfer by assertion.

## Architecture checkpoint and scope
- Extend the existing canonical Standalone lexical generation, not a second index or ranking engine. Preserve Markdown byte/line evidence, typed Properties, links, source seals, hard scope, current-source verification and physical retirement. Use versioned format-specific locators; binary text is extracted representation, not Markdown byte spans.
- Reuse the existing local Docling PDF/DOCX extraction, preflight, native mapping and process supervision candidates (02B/05C, 06G.1a). Their measured historical coverage is not Gate C acceptance. Evaluate the pinned dependencies and exact profile bounds on frozen synthetic fixtures before admission; retain separate extraction and model-tokenizer lifetimes. No new parser stack, mandatory model, producer, service, network or basic-search runtime dependency.
- Keep host-private cache keyed by exact verified original bytes and extractor/schema/options identity, with authenticated compatible reuse and resource/recovery bounds. Never activate untrusted or stale cache. No optional external artifact consumer claim without corresponding trust and denial evidence.
- Admit only local lexical attachment search in this phase; maintain all existing AI/Advanced coexistence and owner/policy restrictions, deny unsupported evidence routes rather than silently broaden them. Authorized linked-card context and native navigation must be proved; distinguish exact Markdown, page-level PDF and file/structural DOCX locator from actual host navigation.
- Retain explicit opt-in and typed unavailable/partial/failure/empty status. No parser invocation for excluded or unverified sources; no source writes, production Vault, active document content, network, model downloads, heavy inference, unreviewed dependencies or new platform claims.

## Traceable candidate checkpoints
1. P1.1a: frozen real RU/EN PDF/DOCX fixtures and oracle, profile selection with existing evidence and measured local candidate; preserve prior independent fixture/selection prerequisites under 06G.1a.
2. P1.1b: format registry, canonical extraction/locator contract, versioned cache and existing authority integration; verify mismatches, bounds, stale/corrupt cache and parser failure isolation.
3. P1.2: native common lexical index, UI/API evidence and original/authorized card navigation for MD/PDF/DOCX, lifecycle and offline/no-provider behavior; leave unclaimed routes explicitly unavailable.
4. Phase close: exact committed HEAD package, applicable full regression, real isolated Linux Obsidian, held-out RU/EN content-only queries, resource/quality evidence and independent full-diff review. No interim merge; one final candidate review and merge only after all gates. No waiver of earlier mandatory independent fixture or design admission gates; reconcile with the reviewed 06G contracts without changing normative requirements.

## Acceptance matrix
| Requirement | Observable evidence |
| --- | --- |
| CAP-01/08/09, P0 | Current verified version and native scope before extraction, index activation, retrieval and navigation; rename/delete/change/exclusion/reload, physical cancellation, incompatible CURRENT, no stale hits; Basic unaffected by optional parser/AI failure |
| CAP-02/03/06/17 | Real mixed RU/EN MD/PDF/DOCX; content-only expected hits, exact source and authentic page/item/table locators, zero fabricated spans; no unreported missing content, honest partial/empty/error; scan OCR remains explicitly unavailable; separate real evidence is required before scan or full PDF-format claim |
| CAP-13 | Exact compatible cache reuse; corruption/forgery/source/profile drift, private storage, atomic recovery and bounds |
| CAP-07/10 | One query and ranking across formats, truthful UI format/coverage/locator, authorized linked-card and original navigation; frozen positives/negatives and measured time/resource/quality against existing reviewed thresholds |
| SDD/SECURITY | License/provenance, process-tree isolation/no egress, no original mutation, unit/integration/Node/Python/build/package/native smoke and applicable GitHub checks; independent exact-head full-diff APPROVE and post-merge CI |

Use separately auditable commits and focused tests per checkpoint in one phase branch/PR. Do not equate SKIP, historical PoC, author self-check or successful CI with new capability acceptance. No readiness or issue closure until applicable evidence exists. Preserve all prior evidence and scope limitations.
