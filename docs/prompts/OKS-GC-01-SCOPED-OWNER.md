# GC-01 residual — one scoped chat operation owner

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Base: `086540689c11b2ebc2df244e11f38dc3d6d4e036`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H, ADR-0018/0019,
0023–0027, SECURITY and SDD. Consolidate the existing scoped slot, request
and verified-history workflow wiring, exact logical revocation and payload
retirement into one scoped chat operation owner. Reuse the existing slot,
operation lifecycle, session store, checks and execution modules. The
controller retains ordered cross-role admission, exact source and Basic
revision/engine checks, generation credential authority, the sole shared
retirement ledger and publication transaction. No shadow slot, second
policy/session/source/credential authority, new pipeline or generic state
bag. Preserve physical release, error precedence, reservation before
effectful callbacks, exact history CAS, logical seal before shared abort
pin transfer and no independent abort/drain path. Keep the controller's
read-only scoped operation observation for existing characterization probes.

Exit: focused synthetic reentrant admission, stale cancel/successor,
retained verified history, source/terminal retirement and shared authority
regression, new exact logical seal/physical settlement test. Full Node/Python,
typecheck, exact-base quality ratchet, build/licenses/package and Publication
Guard; independent exact-HEAD full diff review and protected merge/postmerge
CI. No gate, dependency, production Vault, installed plugin or #155 changes.
