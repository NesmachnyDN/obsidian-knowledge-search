# OKS-06E / OP-01D — durable local budget counter owner

Base: `ac4b667d089aa080e8513e66a467bb48e7713f97` (#276). #167/#58,
CAP/AC-07/09/10/11/14, ADR-0012/0015/0024/0030, SECURITY and SDD.
ITERATION; no role or operational readiness claim.

Reuse the accepted OP-01C arithmetic and input validation, extracting only
its existing immutable snapshot logic for asynchronous use. The counter
owner is one role-independent local Linux transaction owner. Reuse
withPrivateDerivedDirectory (durable authority mode), PrivateKernelLock,
strictFile/parseCanonical/canonical and atomicFile; do not add another
filesystem, lock, network, grant or index mechanism.

A trusted future host supplies the exact canonical private directory
(outside all Vaults), stable opaque operator-budget identity, independently
provisioned epoch, currency and approved immutable caps. All roles and
plugin instances sharing this operator budget must use the same path and
identity. This is a host-local budget; multiple hosts require separately
allocated ceilings or an independently accepted shared accounting owner.
No caller-supplied prior usage, time, reset, refund or implicit initialization.
The owner requires a previously provisioned CURRENT record: exact
schemaVersion 1, budgetId, epoch, currency, lastReservedAt (UTC Unix
milliseconds), approved caps and jointly valid daily/monthly usage. Exact
cap matching prevents a stale owner from applying different caps; no cap
change API here. Persisted usage must fit both fixed caps even before rollover.
The initial provisioned record has zero daily and monthly usage; no imported
historical usage is admitted. Every committed reservation leaves positive
current-day requests; a nonzero month with zero day is invalid. Earlier
monthly usage for each counter must fit the fixed daily cap times the
number of elapsed earlier UTC days, using exact arithmetic (including
equal day/month usage on the first day). Provisioning is not
implemented here; missing/corrupt/foreign state denies, never starts at
zero. Fixture initialization is synthetic only. Trusted local storage and
clock are required; adversarial same-UID rollback, backup restoration or
untrusted wall-clock jumps are not an admitted deployment profile.

Read current state under the exclusive lock for every reservation. Validate
the entire committed state before UTC day/month rollover; reject clock
regression, preserve month totals across days and reset both only on an
advancing month. Capture demand and caps as inert immutable fields before
asynchronous work. Persist both windows and timestamp in one bounded
canonical file using the existing atomic fsync/rename primitive. Return
only after successful durable commit and current lock/path verification.
Lock contention, storage, corrupt-state or uncertain commit failure deny;
never restore an old snapshot or refund. A later attempt reads the actual
CURRENT, not a cached value. Orphan staging files are not recovery authority;
bounded validated private orphan cleanup may occur under the same lock,
only for the exact lowercase UUIDv4 format emitted by atomicFile.
Unknown, unsafe or excessive directory entries deny.

Acceptance: persisted cumulative quotas across owner recreation and
contention, independently admitted UTC period transitions, rollback
denial, strict state/identity/permissions and no implicit reset, conservative
uncertain publication, inert input snapshots and no stale stage adoption.
Synthetic tests only, full regression, exact-base quality and standard
publication/independent review gates.

This increment does NOT issue a dispatch grant. The next trusted caller
must bind the reservation to the exact authorized operation and current
period, consume it once, enforce credential/policy/consent/endpoint/route
admission, and revoke safely. A reservation result alone authorizes no
network request. Explicit first provisioning and clock/storage/operator
deployment admission remain required. No real Vault, credentials, paid API,
S3, settings activation, dependency, ROADMAP or quality-gate change.
