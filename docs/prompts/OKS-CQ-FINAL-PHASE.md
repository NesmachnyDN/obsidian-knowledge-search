# CQ-04–09 aggregated final normalization phase

Maintainer authorization, 2026-12-02: explicitly authorized aggregated PHASE_RUN under AGENTS.md and SDD, issue #184. Base `c68a633585ffa0c6d33ca02d95b86fa9f8716552`. One phase branch and one Draft PR, separately traceable scoped commits and focused tests, no intermediate merges. Final independent full-diff exact-HEAD review and all required CI before a single squash merge; post-merge CI required before initiative acceptance. No self-approval or gate waiver.

## Scope and boundaries

Follow CODE_QUALITY_STANDARDS, SPEC CAP-01–18 and corresponding ACs, ARCHITECTURE, ROADMAP and ADR-0023/0024/0025/0027. Preserve behavior, source freshness, scope, cancellation, ownership, publication, policy and confidentiality. No production deployment, Vault access, provider/configuration changes, new dependencies or quality-gate changes. No PR #155 contour changes without ADR-0025 independent ownership-design gate; classify those separately, not as accepted remediation. Reuse existing owners and libraries; no competing pipeline or speculative abstractions.

- CQ-04: classify residual clones by actual responsibility, consolidate only proven shared behavior with characterization tests; preserve distinct contracts.
- CQ-05A.2 onward: decompose cohesive responsibilities in StandaloneEngine, main composition, NewMaterialTracker, settings and segmented storage. Preserve authority and async fences with their existing owners. No arbitrary line-count splitting.
- CQ-06: verify zero cycles, dependency direction, owner boundaries and no duplicate active retrieval authority.
- CQ-07: prove reachability before dead-code removal; decompose oversized tests by coherent behavior and reuse fixtures only with equivalent contracts. Preserve negative coverage.
- Formatting/static quality: isolated mechanical commits, pinned Prettier config and Ruff; avoid unsafe auto-fixes, new suppressions or control changes. Exact-base ratchet must pass.
- CQ-08/09: compare initial baseline, phase base and final inventory; full regression, typecheck, build, package, licenses, security/dependency and architecture checks; classify residual debt against binding standards. Record each slice contract, changed paths, tests and result in commits/PR. Do not claim completion with unresolved mandatory obligations.

## Execution

Implementation priority Codex (Terra medium, bounded) → verified free GigaChat-4-708B-A41 → ChatGPT with local tools. Review: distinct Codex session → separate ChatGPT conversation. Only approved public source and synthetic fixtures may leave the host; no paid escalation. Single writer per worktree. Record fallback and actual evidence. Local deterministic tools for mechanical changes. Prior merged #197 engineering quality run 46856986224 was cancelled during npm ci; retry initiated. Until successful, prior acceptance remains pending; preparation and independent local validation may proceed but do not merge or claim accepted state.

## Initial slice: formatting and static normalization

CAP-01–18 non-regression, ADR-0023/0024. Apply pinned formatters to tracked executable source only, excluding the controller/#155 gated contour from edits; no semantic edits in formatter commit. Validate exact base, whitespace, typecheck and full regression at phase close; inspect any exceptional formatter or lint changes. Separate subsequent semantic fixes and decomposition contracts.
