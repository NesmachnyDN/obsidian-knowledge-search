# GC-05 residual — authenticated descriptor transaction

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md) and
[GC-05 bounded reader](OKS-GC-05-BOUNDED-READER.md).
Exact base: `2e52f569a07e8778c35e2bff41153198cb60e2a1`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve SPEC CAP-01/06/08/09/10/14/18, ARCHITECTURE, ROADMAP,
ADR-0008/0019/0021–0027, SECURITY and SDD. Retain one BoundedVaultReader
as the sole authenticated root, hard-scope and physical I/O lease owner.
Split descriptor transaction phases inside the same module, without
exporting I/O capabilities or raw descriptor access. Reuse source-stat,
source-proof, source-inventory and source-contracts. Preserve descriptor-relative
no-follow traversal, bounds, original identity/hash, typed failures,
and unconditional descriptor cleanup. Recheck revocation after significant
awaits, including traversal and verification. Retirement waits for physical
settlement, not merely logical cancellation. Separate derived index path
calculation from original reads with an unchanged public re-export. No
dependency, provider, public API, gate, permission, #155, Vault or deployment
change.

Implementation and trade-off:
- Module-private descriptor transaction uses the same reader-owned root,
  admission callbacks and lease. Per-read handles are operation-local;
  both walks use one authenticated root. No alternate reader or second
  persistent authority.
- Pure metadata bounds and proof projection reuse the existing focused
  modules; native enumeration validation grants no scope or file access.
- Normalized reader class 384 -> 275; source file 472 -> 496; old method
  readDescriptor 93 -> 14; transaction function 43, longest class method 28.
  The remaining 25 class lines above target are not an accepted exception.
  A second reader/authority would increase security coupling; assess remaining
  ownership boundaries and alternatives independently in GC-06.
- Synthetic held rewalk/close and substituted ancestor symlink tests verify
  fail-closed retirement and physical completion; the full regression retains
  prior source, scope, identity and lifecycle cases.
- Author validation: typecheck; focused 2/2; Node 1608 PASS / 7 SKIP;
  Python 203 PASS / 6 SKIP; licenses/build, isolated package pack/verify and
  package tests 17/17; exact-base ratchet lint319->318, clones325 unchanged,
  format6 and oversized25 unchanged, zero violations. Initial default package
  refused to overwrite a different existing artifact; isolated packaging
  succeeded without altering it. Independent exact-HEAD full-diff review,
  required CI, protected merge and four post-merge workflows remain mandatory.
