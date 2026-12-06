# P1.5 — bounded operational readiness deadline

Base: `39515f6e6ad13f906d3df4c88e196270f13a33d5`. Parent: #167.
Authority: SPEC CAP-07/09/10, ROADMAP P1.5, ADR-0027, SDD, SECURITY and
CODE_QUALITY_STANDARDS; existing operational runbook and assistant CLI.

The operational `wait-ready` deadline must cover every poll, including a slow
native CLI invocation and the delay before the next poll. Expiry must remain
explicit (`READINESS_TIMEOUT`, unsuccessful exit), even when the last native
status was busy/degraded or had a different diagnostic. A response observed
after the deadline cannot establish readiness. Preserve successful ready and
settled degraded semantics and the existing per-call CLI ceiling and transport
errors. Use the existing adapter and monotonic elapsed time; no new search,
state owner, dependency, provider, listener or source access.

Reproduce with a generated fake native CLI: late readiness, busy degraded
with a long poll interval, successful ready/degraded, and early typed failure.
Measure elapsed time with scheduling tolerance, assert JSON/exit consistency
and no real host or Vault access. Run focused tests, exact-base quality ratchet,
full regression, build, licenses and package checks. Independent exact-HEAD
review and protected merge required. No operational or format admission claim.
