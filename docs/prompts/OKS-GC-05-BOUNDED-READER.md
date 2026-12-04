# GC-05 — Bounded reader responsibility decomposition

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-05.
Exact base: `28bd2c5b21d6a2ad731719f3357d2144c11889af` (#231).
Standard bounded PHASE_RUN, ITERATION profile; cumulative acceptance remains GC-06.

## Traceability and ownership

SPEC CAP-01/06/08/09/10/14/18; ARCHITECTURE canonical original-source
verification; ROADMAP 04A/05E and source lifecycle; ADR-0008/0019/0021–0027;
SECURITY, SDD, GC-00. Keep the sole BoundedVaultReader authenticated root,
scope admission, physical I/O and retirement, original descriptor read and
close chain. Full Markdown inventory remains explicitly denied for attachments
or restricted/revocable scope; its traversal is only an internal observation,
not an alternative reader. Move exact inventory observation, metadata hints
and pure version/proof projection into focused helpers. Reuse shared source
contracts and descriptor identity predicates. Keep existing native enumeration,
file/depth/entry/byte bounds, all-settled batch drain, scope checks, descriptor
ancestry/identity/hash, typed failures and finally close behavior. No new
source/provider permission or public read surface. No new dependencies,
real Vault, deployment, gate or #155 changes.

## Validation and exit

Full Node/Python, typecheck, exact-base quality ratchet, build/licenses/package
and Publication Guard. Focused inventory, source-envelope, source-contracts,
descriptor-lifecycle-equality, hard-search-scope, standalone and revocable
scope tests, with deterministic held metadata/read retirement and descriptor
replacement coverage. Independent complete exact-head review, Ready/CI/merge
and four post-merge workflows. Record actual class/file/method residuals;
no blanket exception or final acceptance from a partial slice.
