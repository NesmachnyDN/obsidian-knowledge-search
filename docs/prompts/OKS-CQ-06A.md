# CQ-06A — pure Markdown evidence verification owner

Base: 1ae939884a19d006f757842637e68bc93eb465f2.
Issue: #184, CQ-06A (first bounded dependency-direction correction).

Preserve CAP-01/06/07/10, AC-01/06/07/10 and AC-11-GRAPH-03.
Apply ADR-0023, ADR-0024 and ADR-0025 ownership/reuse and search-first
principles and CODE_QUALITY_STANDARDS.md. No new capability or profile claim.

Move the single pure Markdown evidence-span verifier from the search
navigation adapter to a Standalone evidence module. Keep the existing
navigation export as a compatibility re-export, not a second implementation.
Use the neutral module directly in Standalone and advanced retrieval. Keep
main composition and existing callers compatible through the navigation export. Preserve all exact-byte, locator, Unicode, line and digest checks,
typed rejection and editor/navigation fences. Factor the verifier into small
cohesive checks, not new framework abstractions. Avoid broad reformatting,
other cycles, storage/lifecycle changes or new dependencies.

Run exact-base quality gate, TypeScript checks, relevant existing adversarial
navigation, graph, attachment and AI evidence regressions, full unit/build/
package CI and independent exact-HEAD full-diff review. Require reduction of the
three Standalone-to-navigation import violations, no new debt, no behavior
change, no private data, no production Vault access or model work.
