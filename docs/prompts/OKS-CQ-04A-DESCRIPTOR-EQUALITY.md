# CQ-04A.4 — Canonical descriptor lifecycle equality

Base: `646a4503a0740c48410f3a4531d95f6dddb5958f`. Issue #184.
CAP-06/08/09/10, AC-06/07/09/10; ADR-0021/0023/0024/0025/0027,
SECURITY and CODE_QUALITY_STANDARDS. The current inventory identifies
normalized runtime duplication between source.ts and lifecycle-ledger.ts:
both compare the same five DescriptorLifecycleProof fields in the same order.
Move the source owner's existing descriptor/version proof types and pure
equality predicate together to a dependency-free source-proof module; keep
the original source.ts type re-exports for compatibility. The ledger imports
the canonical predicate directly. A direct export in source.ts increased its
normalized oversized length by three lines and failed the ratchet; the
cohesive proof contract extraction eliminates that growth without relaxing
any controls. Keep the existing evaluation order, typed input, admission and exact
keys validation, copy/freeze behavior, lifecycle authority, errors and fences.
The tracker comparator has a different property-access order on externally
supplied proof objects; defer that candidate until observable equivalence is
established. Do not combine validation or copying with equality. No new
state, authority, dependency, product support or public protocol. No changes
to #155, Vault, provider, installed plugin or release. Add focused synthetic
coverage for matching distinct records and rejection of each changed field,
including same-byte replacement. Retain all lifecycle regressions. Exit:
reduced duplicate projection, exact-base quality PASS, relevant tests,
independent exact-head full-diff review, required CI and post-merge CI.
