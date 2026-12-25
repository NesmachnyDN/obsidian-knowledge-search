# Anthropic Knowledge Wiki: search-consumer reference assessment

Status: non-normative reference assessment, 2026-12-06. No implementation or gate acceptance.

## Source

[Knowledge Wiki at immutable revision 4a4224bdf0e9cfb3332167b69c90457403813625](https://github.com/anthropics/claude-quickstarts/tree/4a4224bdf0e9cfb3332167b69c90457403813625/managed-agents/knowledge-wiki). Inspected README, prompts, notebook workflow and recorded-result commentary, utilities (normalization, batching, lint and economics). [Root MIT license](https://github.com/anthropics/claude-quickstarts/blob/4a4224bdf0e9cfb3332167b69c90457403813625/LICENSE); no source copied, dependencies added, notebook executed or external AI service called. Retain the MIT notice and review dependencies and data rights if later copying substantial code.

The donor pre-consolidates source documents into Markdown and queries the resulting wiki in read-only sessions. Reported core example: eight filings, 2.8 MB text, 23 minutes, about USD 16. Reported broader benchmark: 27 runs, two judges; small-model wiki answers 93.7/90.2 versus larger-model raw-document answers 94.5/91.1. Approximate amortization at 240 questions is donor-specific. The notebook's six-question cost sample is insufficient for a general claim; models differ, and local OKS costs and quality are unmeasured.

## Disposition

| Idea | Existing owner and candidate evaluation |
| --- | --- |
| Search concise authored knowledge before reading entire originals | P1.4/P1.5, CAP-03/06/07/10: assess bounded relevant excerpts, headings and Properties through the existing canonical lexical/evidence API; compare tool calls, context bytes, latency and correctness. No additional search engine or hard-coded wiki layout. |
| Answer with current evidence, preserve conflicts, qualify absence | Existing 06H.1–3, CAP-06/11: evaluate read-only retrieval of contradictory/superseded authored cards and source evidence; cite actual verified EvidenceHits and distinguish absence in retrieved evidence from corpus absence. No producer-side conflict resolution or new chat prerequisite. |
| Compare curated knowledge and raw originals | P1.5 operational evaluation and optional post-MVP 06H: use frozen synthetic RU/EN single-source, cross-source, temporal, conflict and missing-evidence cases, compare card-only, original-only and both under explicit scopes. Only evaluate supported formats/roles; never silently expand hard scope. |
| Compact current-state sections and links | Treat as ordinary authored Markdown, using existing heading/property/locator behavior. Do not generate or require them; no mandatory producer, private schema, graph or duplicate catalog. |
| Source verification / run coverage | Reuse existing source freshness and coverage diagnostics, no additional indexing or lifecycle authority. |

## What not to copy

Cloud Managed Agents, dynamic execution graph, shared writable memory store, organizer, schema and global wiki index are producer responsibilities or vendor-specific infrastructure. Donor reports roughly 5% line loss on the busiest shared page and unresolved link/alias diagnostics. OKS must remain a standalone read-only consumer, not assume a curated wiki is complete or correct. Do not reuse donor model-upload PDF normalization, character splitting or filename-based identities; existing local format gates and exact evidence contracts are stronger. No automatic summarization, mandatory AI, model-specific dependency, external egress, second index, or source writes.

## Qualification candidates

Within existing P1.5 comparisons, measure exact locator correctness, Recall/Precision@K, elapsed time, calls, context size, source coverage and false absence under explicit card/original scopes; predeclare judgments. Include stale/renamed/deleted sources, excluded originals, conflicting definitions and missing/partial sources. Preserve all hard scope and current-original checks; an admitted card must not implicitly authorize its linked original or any derivative disclosure. Keep Basic offline independent. Optional AI evaluation after applicable gates must compare same model and question set first, record separate model-size arms and actual tokens/cost, include producer build/refresh expense if evaluating combined economics, and require independent correctness assessment before claiming savings.

Authority remains [ADR-0023](../adr/0023-standalone-consumer-reuse.md), [ADR-0024](../adr/0024-search-first-minimum-complexity.md), [ADR-0027](../adr/0027-practical-mvp-first.md), [ADR-0028](../adr/0028-zero-setup-practical-search.md) and existing CAP/AC. No new milestone, sequence change, production data access, provider approval or executable change is implied.
