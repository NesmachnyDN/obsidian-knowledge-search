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


B-03 remediation (independent REQUEST CHANGES on PR #274): the trusted
assertion and internal dispatch callbacks must return exactly `undefined`
synchronously or throw. `void` admits async implementations in TypeScript.
Validate the actual return once at the existing binding owner; any other
value denies, including resolved/rejected promises and thenables. Observe
native promise rejection without waiting for authority or invoking arbitrary
thenables. Retain the immutable operation binding and deadline checks.
Test compile-time rejection of async/void assertions and runtime denial at
initial admission, DNS completion, authenticated TLS and result publication;
pre-dispatch denials must release zero HTTP bytes (including credentials).
A post-dispatch denial suppresses the result, not already authorized bytes.
No change to the trusted caller, endpoint, or provider admission scope.

### B-03 residual / B-04 root-cause remediation

ADR-0024 assessment: the only reachable cloud transport call site is synthetic;
the production pilot retains its existing shared transport. The structural
callback boundary is unnecessary before a real cloud adapter exists. A native
Promise rejection observer is not universal: Promise.prototype.then itself
uses species construction, which can throw; awaiting or assimilating a thenable
would execute arbitrary code and change the synchronous contract. Rejecting a
return value cannot undo callback side effects or guarantee rejection handling.
Do not install process-wide rejection handlers or attempt a JS sandbox.

Replace only the structural transport assertion with a concrete, nominal
CloudDispatchAuthority over an already-bound active operation context, exact
origin, fixed role path, wire hash and effective deadline. This is the existing
transport binding, not a second policy/grant issuer: its private snapshot and
irreversible revocation replace the prior callback's current-state assertion.
The future trusted caller must bind the active context before constructing the
binding and enforce all separately accepted authorization, credential, policy,
one-shot consent and budget rules, revoking the binding and operation signal
synchronously. No new caller or production grant exists here. Non-virtual
checks reject structural forgeries without reading callback properties or
constructing a Promise. Arbitrary code already trusted inside the plugin is
not an isolation boundary. Internal socket callbacks remain synchronous and
are supplied only by the shared transport.

The previous callback-specific rejection-observation mechanism is superseded,
not the fail-closed acceptance requirement. Retain all seven invalid-return
producers at all four intended boundaries as structural forgery regressions;
add the throwing-species producer. They must be rejected before invocation,
with no HTTP bytes, thenable/species access or unhandled rejection. Preserve
concrete revocation checks at the four boundaries, exact immutable binding,
and typed denial of an unexpected internal synchronous return. The same
active-deadline check brackets every assertion in a try/finally: terminal
CANCELLED/TIMEOUT wins on success, denial or invalid return, including both
orders of cancellation/expiry. No new deadline owner or budget renewal.
Test all boundaries, first terminal reason, pre-dispatch zero bytes,
post-dispatch result suppression and recovery. No changes to quality gates,
provider authorization or the roadmap.
