# GC-01 residual — optional evidence preview lifecycle

Base: `57c5da81de69996b7d98a6014b7cd2c10a66cfe8`. Issue #200.

## Contract

Preserve CAP-01/06–11/14/18, the GC-01 protected ownership design and ADR-0026.
No change to public API, role admission, clock/expiry semantics, credentials,
policy decisions, source scope or physical retirement. Compose the existing
prepared-slot and timer owners with the credential read exclusion; keep exact
shared retirement and publication with the controller. Reuse policy digest
functions and gate; extract role-specific binding checks without introducing
a second policy authority. Preserve the order of every synchronous check and
the final exact-slot test after callbacks. No new runtime dependency or gate change.

## Scope and evidence

- Move preview claim/current/clear/expiry, read exclusion and timer lifetime
  together; retain defensive observations for existing characterization probes.
- Move optional evidence policy input, currentness and evaluation binding;
  retain selected host policy ports and gate ownership in the controller.
- Synthetic tests: a reentrant callback replaces a preview while its read is
  invalidated; the successor must retain its timer, slot and credential.
  Unbound preparation remains private on poll and retires only on explicit
  cancellation. Existing policy and evidence suites must remain green.
- Exact-base quality ratchet, typecheck, complete Node/Python regression,
  build/package/license/publication checks and independent exact-HEAD review
  before standard CI/merge. No production Vault access or deployment.

## Non-goals

No retained-chat or Basic ownership change, new store or retry behavior,
policy admission expansion, semantic search feature or size exception.
GC-06 cumulative acceptance is not implied by this slice.
