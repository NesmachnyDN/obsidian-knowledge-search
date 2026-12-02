# CQ-04A.1 — Canonical local worker launch

Base: `31535415cad0b4d0eb4980d7582445c81ad8830d`. Issue #184. Engineering
quality standard / SDD, CAP-02/04/09/10/17 and AC-02/04/09/10/17 preservation;
ADR-0023/0024/0025/0027. No new capability or product acceptance claim.

The inventory identifies three same-owner clone pairs in advanced/runner.ts:
one exact and two renamed/literal-normalized. Consolidate only the repeated
systemd-run argv construction and process spawn/assignment. The existing runner
remains the physical admission/retirement owner; the small pure command builder
has a closed one-shot/extraction-session lifetime distinction. Reuse existing
Node spawn and localEnv; no new dependencies, SDK or process management layer.
Preserve exact command argument order, executable, shell:false, detached pipes,
whitelisted environment, cgroup memory/CPU/pids/swap/network/privilege and stop
properties, 120s versus 300s RuntimeMaxSec, interpreter isolation flags, and
operation-specific entry path. Keep existing admission checks, deadlines,
exception mapping, cancellation, ownership, exchange and retirement unchanged.
No cross-profile convergence, provider/runtime install, real Vault access or
changes to #155 or #182 (which owns other affected product contours).

Test exact argv for both lifetimes with synthetic path values, path argument
boundaries and fresh arrays; run relevant synthetic runner/extraction/lifecycle
regression, typecheck, exact-base quality audit (no worsening, target all three
runner clone pairs), required CI and independent full-diff review. No heavy
model/runtime download or production deployment. Opt-in real host/model tests
remain separately gated; report skipped tests rather than claiming acceptance.
