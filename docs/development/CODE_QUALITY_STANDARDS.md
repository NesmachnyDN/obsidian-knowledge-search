# OKS engineering quality standard

Applies to all authors and reviewers, including ChatGPT, Codex, GigaChat and other
coding agents. It refines the engineering section of [SDD](SDD.md) without
changing the product specification, runtime admission or roadmap acceptance gates.
Use the exact-base quality ratchet before every executable-source PR.

## Engineering obligations

- Preserve the nine [search-first principles](../adr/0024-search-first-minimum-complexity.md).
  One canonical retrieval/evidence authority; separate UI/host adapter, pure contracts,
  extraction, persistence, search, optional AI transport and policy/lifecycle.
- Reuse in this order: existing focused contract/owner, standard library/platform
  primitive, installed dependency, official SDK, mature focused library, custom code.
  Record why earlier options do not fit for new or materially extended generic
  infrastructure. Check same responsibility, not only identical text.
- Prefer cohesive modules, explicit types, understandable names, bounded resources,
  explicit side effects and failure paths. No speculative abstraction or parallel
  implementations. No production imports from tests/benchmarks. No UI/Obsidian
  dependency in standalone search; move shared invariants to a neutral owner.
- Format changed source; do not compress statements to conceal size. Explain
  non-obvious intent, invariants and trade-offs, not syntax. Use real product
  terminology and established localization; no invented UI facts or statuses.
- Prefer observable, deterministic tests including negative cases, recovery,
  lifecycle and security. Share fixtures/builders only when their contracts match.
  Do not remove coverage, change acceptance, or weaken security to pass a gate.

## Size and complexity

Targets are at most 500 lines per runtime file (review cohesion well before this),
250 per class and 60 per method/function; above 500 per class or 150 per function
normally decompose. Tests should be focused; 800 lines is the automated test-file
ceiling. Use normalized formatter output for size, so compact style cannot hide
debt. A review of architecture and responsibility is still mandatory. Complexity
above 15 per function is flagged; new or increased findings fail.

The automated gate compares each finding against the exact Git base with the same
pinned tools, not global averages or a manually editable grandfather list:

| Gate | Implementation |
| --- | --- |
| Python | Ruff formatting, error/import/bugbear/complexity rules, runtime import boundary |
| TS/JS | Prettier, Oxlint correctness, complexity, function length, import cycles and selected restricted imports |
| File size | Formatted source budgets: 500 for runtime/tools/benchmarks, 800 for tests |
| Python symbol size | AST: 500 class, 150 function, including nested symbols |
| Clones | jscpd exact and consistently renamed/literal-normalized fragments; 8 lines, 70 tokens; new fingerprints or file-pair multiplicity fail |
| Suppression | No new inline lint/format/clone/type-check suppressions as a substitute for remediation |

Existing debt may remain but must not increase per file, symbol, diagnostic or
clone pair. New/changed lines must match the pinned formatter; reduce old debt
in separate focused PRs. The gate must fail if a tool, source inventory or base
is unavailable. Generated build output, installed dependencies and ignored local
artifacts are not source. The inventory covers JS/TS module extensions and Python stubs; sources above the scanner size limit fail closed. New source roots require explicit reviewed admission.
No inline bypass or unreviewed exclusions. Never relax the gate just to make CI green.

## Proportionate quality-gate change control

Maintainer decision, 2026-12-02: keep the existing mandatory exact-base quality
ratchet, pinned analyzers, protected develop checks and independent SDD review.
For this project's single-maintainer delivery model, process discipline is the
chosen control against accidental or agent-driven weakening of quality checks.
Additional enforcement infrastructure is not a prerequisite for debt remediation.

- Any change to gate implementation, rules, thresholds, source inventory/exclusions,
  suppression policy, analyzer versions or the required quality workflow must use
  a dedicated bounded PR with explicit maintainer authorization for that change,
  documented rationale, applicable negative/non-regression tests, exact-HEAD
  independent review and mandatory CI. A normal product implementation assignment
  does not grant this authorization. Do not combine such changes with product
  fixes to turn a failing check green; a genuine analyzer defect needs its own PR.
- Keep routine dependency updates subject to normal SDD and license/provenance
  review; updates affecting the quality analyzers also follow the rule above.
  The independent reviewer must examine changes to the quality control itself,
  not just the resulting green status. Existing requirements remain binding.
- Do not introduce a separate gate repository, additional reviewer accounts,
  dedicated external services or complex permission/enforcement mechanisms
  without a new maintainer decision supported by a concrete observed need.
  This is a proportionate process control, not a technical guarantee that a
  maintainer cannot change their own repository. No existing protection,
  independent-review requirement or product security gate is removed.

Direct engineering effort toward verified duplication, dependency cycles,
responsibility-based decomposition, demonstrably unused code, unnecessary
abstractions and test maintainability. Follow the bounded continuation in
[the debt inventory](code-quality-baseline.md) without changing the product
roadmap or delaying practical MVP acceptance solely for speculative tooling.

Tool findings are candidates, not proof of interchangeable contracts. TypeScript
class size, semantic clone/ownership analysis, dynamic import boundaries,
unused-export reachability and architecture-wide dependency assessment remain
explicit review responsibilities. Static tools do not replace runtime or security
tests. Review duplicate candidates for actual identity, side effects, scope,
lifecycle, error semantics and appropriate owner before consolidation.

## Reproducible local preflight

Use Node 22 and Python 3.12. Install development tools only; they are not shipped
in the plugin, parser runtime or standalone package.

```bash
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install --require-hashes -r config/quality/requirements.txt
git fetch origin develop
.venv/bin/python scripts/code_quality.py --base origin/develop
npm run typecheck
npm test
npm run test:python
npm run licenses
npm run build
npm run test:package
```

With the environment activated, `npm run quality -- --base origin/develop` is
equivalent. CI uses the PR's actual base SHA and checked-out merge candidate, and
the previous SHA for a develop push. The local gate includes tracked and nonignored
new source files; it formats temporary snapshots only. Run against a fresh base
and inspect actual writers before edits. For an inventory without source
fragments, add `--audit` and redirect to an ignored local artifact. Audit locations
refer to formatter-normalized code, not necessarily working-tree lines.

The dedicated engineering-quality job runs for PRs to develop and pushes to develop. CI keeps the existing validation job and all functional/security checks. A green
quality gate is not independent SDD review or a release/operational acceptance.

## Tool selection and provenance

Reuse TypeScript 7 and existing npm/Python test pipeline; add only pinned
development tools. Oxlint provides native TS/JS lint/import analysis without
requiring a second TypeScript compiler or parser compatibility downgrade.
Prettier supplies standard deterministic TS/JS formatting; Ruff supplies
Python lint/format without a second framework. jscpd's pinned local token
detector supports exact and renamed clones in both languages; no semantic model,
embedding API, provider connection or remote source processing is enabled.
No runtime dependency or plugin artifact is changed.

Tool versions and hashes are locked in package-lock.json and
config/quality/requirements.txt. Prettier and Oxlint are MIT; Ruff's wheel
metadata and installed notice are verified. The jscpd 5.4.3 npm wrapper/native
release omits the notice; the exact published source commit
[b82d841](https://github.com/kucherenko/jscpd/tree/b82d84186389590fed0813d005391f3b8147dcfa)
supplies [its MIT notice](../third-party/jscpd-5.4.3-LICENSE.txt). The license
checker admits only reviewed pinned development releases, same-version optional
native packages declared by the parent and exact notice hashes. Future upgrades
require fresh license/provenance and analyzer regression review.

See [initial debt inventory and remediation sequence](code-quality-baseline.md).
