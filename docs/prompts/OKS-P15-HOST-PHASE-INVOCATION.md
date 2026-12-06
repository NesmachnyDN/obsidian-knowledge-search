# P1.5 — restore native host phase invocation

Base: `c731d0161710378798c148fcde88d78580f6056f` (develop), parent #167.
Authority: SPEC CAP-07/09/10/17, ROADMAP P1.5, ADR-0027, SDD, SECURITY.

The existing disposable host smoke returned `=> initial` instead of its native
phase PASS marker. CQ normalization made four arrow-function files standalone
statements ending in a semicolon, while the shell appended a call expression.
Restore actual invocation across the eight affected existing phase call sites.
Use one test-only shell helper, explicitly parenthesize the function and remove
only its terminal separator; retain the exact phase arguments, deadlines, host
isolation, assertions and failures. No changes to product code, quality gates,
CI, requirements, dependencies, admission, or the real Vault. Do not claim
untested host modes passed. Add deterministic tests that exercise the helper
with a fake CLI and syntax-check every affected actual source, including the
formatted and legacy form; run the isolated P1 native host smoke if available.
Full regression, exact-base quality, independent review and protected merge.
