# CQ-04A.2 — One initial-baseline publication guard

Base: `a88eb79879528ecd25a6a1340f249dd0eba73f55`. Issue #184. Engineering
quality standard / SDD; CAP-08/09/10, AC-11-POLICY-02/03 and historical
ADR-0021 safety preserved under ADR-0023/0024/0025/0027. No new grant,
policy authority, lifecycle owner, marking feature or product acceptance.

The inventory identifies one exact pair inside ai/lifecycle-ledger.ts: both
initial-baseline operations validate and capture the same native guard and
check closing/abort before and after the host callback. Consolidate only that
same-owner invariant in a private synchronous helper; retain the distinct
initial-empty and pristine-baseline publication sequences, validation order,
callback binding, exception timing, revalidation, CAS, anchor switch and
retirement. The live-transition guard catches host exceptions differently;
leave it unchanged. No new dependencies, shared state or generic guard layer.
Do not change #155/#182 or any accepted provider/source authority fences.

Use the existing synthetic ledger fixture, moving it to a test-only helper
without changing setup/cleanup semantics, to avoid enlarging the oversized
policy-2e2 suite or copying setup. Reuse that same fixture in policy-2e3b for
its equivalent synthetic reader/ledger open and cleanup lifecycle; retain
its separate restore-specific context, ownership, seed/reopen and path IDs. Add direct tests of both initial operations:
malformed guard rejected before transaction, false/throw/abort in host guard
fail closed and do not publish on reopen; a valid empty-epoch initialization
still requires explicit confirmation. Preserve the existing mutation, CAS,
commit-point, lock, crash and native-owner tests. Exact-base quality audit must
show target clone removal, no new/worsened debt; typecheck, focused synthetic
ledger/native baseline regression, applicable CI and independent full-diff
review. No real Vault, host-wide modification, provider or release claim.
