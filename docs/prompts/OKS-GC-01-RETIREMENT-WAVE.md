# GC-01 residual — bounded retirement wave and explicit recovery

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Base: `6b11428dc1c63903070b0f8be45465993d12239e`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP, ADR-0018/0019,
0023–0027, SECURITY and SDD. Reuse the sole RetirementPinLedger and
RetirementPublication. Move wave markers, bounded attempt execution and
pin failure-domain classification together into the ledger that owns
pins. Controller continues to enumerate the exact cross-role owner set,
coordinate source/Basic and terminal cuts, and publish after ledger
settlement. Preserve source promotion/restore, terminal retry eligibility,
source skip, concrete attempts, error reporting, role notifications,
failure-domain distinctions and the precise order of all synchronous
callbacks. No duplicate pin registry, state, authority or retry path.
Keep explicit control recovery and engine/revision fence in the controller,
with narrowly factored recovery and currentness checks.

Exit: direct ledger wave test for nested drain, source promotion and
terminal retry; existing source, role, shared authority, terminal and
control regressions. Full Node/Python, typecheck, exact-base quality
ratchet, build/licenses/package and Publication Guard, independent
exact-HEAD review and normal protected merge/postmerge CI. No gate,
dependency, production Vault, installed plugin or #155 changes.
