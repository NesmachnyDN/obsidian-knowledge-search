# GC-01 residual — retained generation orchestration

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01(d).
Base: `ac431ef0543401bdcd9938cc66e1da5277693e2f`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H, ADR-0018/0019,
0023–0027, SECURITY and SDD. Consolidate retained generation draft,
attestation, preparation, confirmation, credential replacement and
history publication composition with the existing retained checks in a
focused orchestration adapter. Keep the existing per-turn lifecycle,
shared credential and policy gate, generator, session store, scoped slot
and retirement ledger as sole owners of their respective mutable state.
The controller retains cross-role admission and exact owned-turn lookup,
source/Basic revisions and retirement/publication authority. Preserve
synchronous ordering and lazy capability reads; never snapshot a mutable
binding early or duplicate a credential, history, preview or operation.
No new provider or general-purpose context. Public signatures unchanged.

Exit: existing retained-generation lifecycle/checks, scoped chat,
source/terminal/shared authority, policy and optional-role tests plus
negative foreign-owner credential-clear characterization. Full Node/Python,
typecheck, exact-base quality ratchet, build/licenses/package and Publication
Guard, independent exact-HEAD full-diff review, protected merge/postmerge CI.
No gate, dependencies, production Vault, installed plugin or #155 changes.
