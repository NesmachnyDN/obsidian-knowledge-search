# OKS-06E / OP-01B — shared bounded HTTPS transport mechanics

Base: `9d3b5f36cc692f5292f994a27bd39ef8ae57a6e7` (#273). Existing #58/#78,
CAP-07/09/10/14, ADR-0012/0015/0030, SECURITY and SDD. ITERATION.

Reuse the existing bounded JSON request owner, deadline, wire bounds, response
validation, concurrency, error mapping and cancellation. Keep all existing
loopback callers and pilot endpoint admission unchanged. Introduce a protected
internal HTTPS request path for a future trusted role adapter, with exact
canonical origin policy, fixed existing role paths, direct connection, explicit
TLS validation and hostname, no redirect, no proxy, and pinned IPv4 DNS lookup.
Conservatively reject non-public IPv4, IPv6-only, malformed and mixed unsafe
answers; no automatic family or address fallback. Cancel resolver on settlement.
Preserve response bounds and sanitized errors. No new dependency or gateway.

The endpoint policy is not provider authorization. The protected primitive
requires a trusted caller's current dispatch assertion; no production cloud
caller, credential resolver, grant issuer, budget authority, settings activation,
provider selection or real remote request is admitted here. The future caller
must enforce separately approved provider/role/route, exact payload, dedicated
credential epoch, one-shot consent and pre-reserved local cost/token/request
budgets and synchronously revoke its operation signal. No public API exposes
this path. No Vault input, actual credentials, paid requests or cache activation.

Acceptance: deterministic public/private/malformed DNS policy and local mock
TLS request tests (test-only DNS and certificate trust substitutions); reject
bad certificate, wrong hostname, redirect, unauthorized endpoint, cancellation,
invalid response and concurrent request; preserve all local regression. Exact
base quality, typecheck, Node/Python, licenses, build/package, publication guard,
independent review and applicable CI. No actual provider or Gate B claim.
