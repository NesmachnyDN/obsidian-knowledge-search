# Initial engineering-quality debt inventory

Maintainer-authorized OKS quality initiative, separate from runtime product
delivery. Comparison commit: `2d8acfd486d371493fb722f873424c8cbcd3990c`.
The code-quality gate scans all 313 tracked TS/JS/MJS/Python files in engine,
plugin/src, scripts, tests and benchmarks. Measurements use the pinned formatters
and analyzers in this PR. They are static candidates, not counts of confirmed
runtime defects.

| Observation | Baseline |
| --- | ---: |
| Source files | 313 |
| Files differing from canonical format | 312 |
| Lint/complexity/architecture diagnostic occurrences | 544 |
| Over-budget formatted files (runtime/tools 500, tests 800) | 33 |
| Clone pairs after formatting (exact + renamed, including same-file) | 421 |
| Clone pairs wholly within runtime source | 60 |
| Exact runtime clone pairs | 3 |
| Renamed/literal-normalized runtime clone pairs | 57 |
| Import-cycle diagnostics | 4 |
| Standalone-to-search restricted import diagnostics | 3 |

The raw (unformatted) token scan found 114 pairs; the normalized scan reveals
more because dense one-line source conceals the minimum line threshold. Do not
compare those different measurement profiles as a regression.

### Priority source debt

| Module | Original physical lines | Formatter-normalized lines |
| --- | ---: | ---: |
| plugin/src/search/controller.ts | 2411 | 4497 |
| plugin/src/standalone/engine.ts | 1434 | 2338 |
| plugin/src/main.ts | 1214 | 2171 |
| plugin/src/ai/new-material-tracker.ts | 723 | 1456 |
| plugin/src/search/settings-tab.ts | 644 | 1298 |
| plugin/src/standalone/segmented-generation.ts | 487 | 1171 |
| tests/plugin-lifecycle.test.ts | 3035 | 6202 |
| tests/standalone.test.ts | 2585 | 4589 |

The largest diagnostic categories are TS/JS complexity (206), Python unsorted
imports (103), TS/JS functions beyond the length ceiling (64), Python import
position (37), TS/JS unused variables (29), Python unused imports (13), Python
complexity (11). Four cycle diagnostics involve advanced/protocol,
standalone/contracts and standalone/native-document; inspect actual import
semantics and do not infer four separate cycles. Three Standalone modules import
verifySpan from search/navigation, an opportunity for neutral evidence ownership.

Repeated test setup and localization can be justified; the clone report is
evidence for triage, not a bulk delete/merge instruction. The complete inventory
is reproducible with `scripts/code_quality.py --base <sha> --audit`, which
prints paths, rule IDs, severity, sizes and normalized clone coordinates without
source fragments. Do not publish local paths, private data or reports containing
Vault content.

## Bounded continuation (independent review for each PR)

**Maintainer priority decision, 2026-12-02:** retain the accepted quality gate and
its proportionate [change control](CODE_QUALITY_STANDARDS.md#proportionate-quality-gate-change-control).
Do not schedule additional gate-protection infrastructure as a prerequisite.
Preserve the historical baseline above; track actual delivery status and current
measurements in [issue #184](https://github.com/NesmachnyDN/obsidian-knowledge-search/issues/184).
CQ-01–03 and the subsequent lexical-suppression correction have been delivered
(#183, #186); #185 corrected the evidence-verifier dependency direction.
The remaining engineering work is ordered by verified duplication, unjustified
cycles, cohesive decomposition, unused-code reachability and simplification,
then test maintainability and cumulative evidence. Apply this order within
eligible bounded slices; retain all product roadmap and security dependencies.
Do not treat an unchanged debt count as debt removal, or defer a necessary
product fix merely to complete the entire engineering initiative.

1. CQ-01–03: establish and independently accept the standards, baseline and
   deterministic quality gate; require the dedicated engineering-quality job on develop.
2. CQ-04: triage the 60 runtime pairs by owner/contract and exact evidence.
   Separate justified repeated declarations/localization from real duplication.
   Converge proven shared behavior with characterization tests, not generic
   abstractions added merely to remove similar lines.
3. CQ-05: decompose SearchController and StandaloneEngine by actual source,
   index, retrieval, lifecycle and provider boundaries; preserve cancellation,
   source seals, hard scope, current evidence and one search pipeline.
   First remove verified cyclic/incorrect dependency direction. Do not rewrite.
4. CQ-06: evaluate legacy Advanced/Standalone and optional policy owners
   against ADR-0023/0024/0025. No second active pipeline and no removal of
   security/coexistence fences without negative regression evidence.
5. CQ-07: decompose oversized test suites and reuse coherent fixtures without
   reducing coverage; assess Type-3 near misses, dead-code reachability and
   semantic duplication as review candidates.
6. CQ-08–09: cumulative focused/functional regression, exact-HEAD independent
   reviews, CI and measured ratchet improvement. Reconcile open product PRs
   with the accepted gate and preserve P1.5 operational acceptance obligations.

No runtime source or product contract change is included in CQ-01–03. Do not
perform a repository-wide reformat in a feature PR, modify active unrelated
worktrees, deploy a plugin, access a real Vault or rebuild its index for this
engineering initiative. Track subsequent bounded work in GitHub; do not label
static findings as automatically accepted remediation.
