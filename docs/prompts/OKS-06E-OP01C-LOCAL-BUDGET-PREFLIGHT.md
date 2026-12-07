# OKS-06E / OP-01C — local budget reservation preflight

Base: `2bf692de31bef47a5d9e5adac6837cb4c3a0a88b` (#274). #167,
CAP/AC-07/09/10/11/14 (preparatory budget safety only),
ADR-0012/0015/0024/0030, SECURITY and SDD. ITERATION.

OP-01A and OP-01B require hard local request, token and cost reservation
before the trusted cloud caller may dispatch. The existing active deadline
and transport concurrency owners do not own monetary or token counters.
Add only pure, role-independent reservation arithmetic; no new state owner,
grant, transport, configuration field, persistence, background task or
production caller. Reuse ProviderFailure and existing error codes.

Inputs: authoritative daily/monthly usage and caps, positive upper-bound
input tokens, nonnegative upper-bound output tokens, and nonnegative price
ceilings in integer micro-units of the same approved currency per million
tokens. No defaults, currency conversion, inference of prices or observed
usage substituted for upper bounds. The caller must establish these bounds
and pricing applicability (including any other billed components) separately.
Use exact integer arithmetic with cost rounded upward and checked safe-integer
conversion. Deny malformed values, contradictory daily/monthly usage or
any limit excess. Return an immutable charge and both updated counters,
without mutation or partial reservation. A failed/unknown outcome cannot
release a committed reservation via this API; no refund/reset operation.

This is not a budget authority or durable enforcement. A future trusted
owner must establish applicable day/month identities, atomically persist
both counters, handle restart/rollover/concurrency and bind the reservation
to the exact authorized operation before any dispatch. Reusing an old
snapshot is not authorized. Actual provider/role/route admission, exact
payload consent, dedicated credentials, limits and pricing evidence remain
separate prerequisites. No cloud requests, paid usage, Vault, S3 or settings
activation. No new dependencies, gate or roadmap changes.

Acceptance: exact cap, rounding, free-price case, each independent daily and
monthly cap, malformed and overflow cases, repeated reservation on returned
counters, immutability and conservative unknown-result accounting. Full
regression and standard publication/independent review gates.

### Independent review remediation (B-01, W-01, W-02)

Every committed reservation adds one request, at least one token, and a
nonnegative cost to both windows. Validate accumulated day usage and the
nonnegative month-minus-day difference: tokens cannot be fewer than
requests; zero requests imply zero tokens and cost. This also establishes
valid month totals. Reject impossible states as CONFIG_INVALID, without
applying usage invariants to independent caps or attempting historical
pricing reconstruction. Period identities and actual state provenance
remain the responsibility of the future trusted owner.

Require authoritative inert snapshots with required own enumerable data
fields; do not invoke ordinary getters or inherit required fields.
Normalize descriptor-read failures to CONFIG_INVALID without exposing
exception details. Extra fields are unused. This is not a sandbox or
a guarantee against arbitrary trusted JavaScript/Proxy code. The owner
must supply validated authoritative snapshots, not executable inputs.
Regression includes impossible totals and prior-days differences, valid
mixed-price sequential reservations, independent caps, descriptor
failures and safe-integer quota edges with consistent prior usage.
