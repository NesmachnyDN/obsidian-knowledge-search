# P1.5 — Real Corpus & Operational MVP

Status: maintainer-authorized aggregated PHASE_RUN candidate.
Base: `d32eccacf1533f626242a9c8cf016b86118a8d85` (`develop`).
Authority: SPEC practical document MVP, ROADMAP P1.5 / issue #167, ADR-0015/0017/0023/0024/0025/0027, SECURITY, SDD, P1.4 assistant CLI contract.

## Goal

Make the already accepted unified local lexical/document search practically usable on the maintainer's real Linux Obsidian corpus without cloud inference, repeated unjustified rebuilds, or a parallel search engine. Preserve one canonical retrieval/evidence authority for UI and Assistant CLI.

The private real corpus is evaluated only on the authorized workstation. Its contents, filenames and excerpts MUST NOT enter this repository, PR, CI, issues, Codex prompts, or logs. Only sanitized aggregate counts/metrics may be recorded publicly.

Observed sanitized scale baseline after configured hard-scope exclusions:
- 3,530 supported sources total;
- approximately 1.32 GiB source bytes;
- 2,103 Markdown, 400 PDF, 227 DOCX, 121 XLSX, 43 PPTX, 13 ArchiMate, 3 CSV, 620 TXT;
- 700 supported files exceed the historical 64 KiB source bound.
This baseline is operational evidence only, not a public sample corpus.

## Required outcomes

1. Replace pilot-only global bounds that exclude normal real-corpus operation with a measured, resource-safe production envelope. Do not merely raise constants without understanding memory/disk/serialization and parser-specific protections.
2. Keep strict format-specific extraction defenses against malformed ZIP/XML/PDF inputs, oversized decompressed members, excessive pages/items/blocks, child-process/resource abuse, and partial publication.
3. Preserve hard search scope before extraction/indexing and preserve stale-hit suppression/source verification.
4. Unchanged corpus must reuse a compatible persisted generation across restart; ordinary searches must not rebuild it. One changed source must cause only the minimum required reprocessing. Compatible extraction cache entries must be reused.
5. The 30-second source audit remains query-driven, not a background timer. Measure its cost and optimize only if evidence requires it; do not weaken source freshness.
6. All eight accepted practical formats remain locally searchable through the same pipeline: Markdown, PDF, DOCX, XLSX, PPTX, ArchiMate, CSV, TXT.
7. Provide local, privacy-safe operational tooling that can inventory/index a real Vault and emit only sanitized coverage/performance metrics. No real source content in repository artifacts.
8. Preserve P1.4 bounded Assistant CLI and shared UI/CLI evidence contracts.
9. No embeddings, dense/hybrid retrieval, reranking, LLM generation, OCR claim, MCP server, REST service, graph search, or cloud index is introduced by this phase.
10. Cloud AI providers remain disabled; operational acceptance must support network-denied indexing/search.
11. Provide build/install/runbook material sufficient for an accepted package to be installed in an authorized Linux Vault after all gates pass.
12. Public docs describe generic product behavior only. Device-specific paths, private topology, real corpus names and confidential evidence stay local.

## Delivery structure

This task is an explicit maintainer-authorized aggregated phase exception under SDD. Use one branch and one PR into `develop`, but keep independently auditable commits:
- production scale/lifecycle implementation + regression tests;
- privacy-safe operational corpus/benchmark tooling;
- install/operations documentation and package verification;
- remediation commits if required.

Do not merge intermediate commits. Final independent review must cover the complete pinned diff at the final exact HEAD. Any remediation after review invalidates that approval and requires a fresh full-diff review.

## Validation

At minimum:
- focused unit/integration tests for changed bounds, persistence, lifecycle, cache reuse, hard exclusions and all eight formats;
- typecheck, build, Python tests, package verification, license/dependency checks;
- bounded synthetic scale tests under network denial and resource supervision;
- isolated representative and then full private corpus checks on the authorized workstation, with only sanitized aggregate evidence retained;
- restart/index reuse, single-file incremental change, rename/delete, Properties/filter and hard-exclusion negative tests;
- UI/real Obsidian host smoke and Assistant CLI smoke using the same index authority;
- initial indexing duration, peak memory, index/cache disk usage, cold/warm/P50/P95 query latency, restart recovery and incremental update metrics;
- zero configured/called cloud embedding, generation and reranking providers.

No acceptance assertion may be weakened to obtain PASS. Unsupported/partial/resource-limited files must remain explicit and measurable.

## Exit

Final candidate is eligible for merge only after:
- no mandatory blockers remain;
- exact-head independent review returns APPROVE;
- applicable CI passes;
- sanitized PR evidence is complete.
After merge and post-merge CI, install only the accepted package into the authorized working Vault, with backup and rollback, then perform read-only operational verification. Do not change Vault knowledge, metamodel, sync settings, unrelated plugins or source files.
