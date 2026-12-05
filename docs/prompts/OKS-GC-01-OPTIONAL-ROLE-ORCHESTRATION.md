# GC-01 residual — optional role admission and orchestration

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01(e).
Base: `2fe5fe0f8aff9cb5b81266f2c32f9fec421e0974`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H,
ADR-0018/0019/0023–0027, SECURITY and SDD. Consolidate the optional
generation/rerank view identity, synchronous admission depth and
credential-bearing handoff into the existing GenerationTransitionOwner
(or a focused role owner composing it, without duplication). Transfer the
role-specific preparation and confirmation admission orchestration to
that owner using narrow operation-specific ports. Reuse the sole preview
owner, active evidence operation owner, policy preparation owner,
credential, policy gate, rerank profile, and existing prepare/confirm
workflows. If useful, move focused policy/confirmation checks into
cohesive stateless adapters; do not make a new controller-sized service.

Controller retains shared cross-role admission, Basic/source revisions,
logical retirement, bounded pin ledger, source checks and publication.
Preserve current predicate/callback ordering, short-circuiting, default
view identity, async versus synchronous error behavior, synchronous
depth scope (not held across awaits), foreign-view rejection and
generation-before-rerank close cancellation including reentry.
No second slot/credential/consent/state store, no general host bag, no
runtime controller import. Retain all public signatures and test probes.
Document which state and writers moved; remove obsolete private methods.
Target <=250 normalized lines per new/expanded class, <=500 per runtime
file, <=60 per method and no new lint/clone/size debt.

Exit: direct owner probes for view membership, reentrant close and
admission-depth unwinding plus existing optional evidence, policy,
credential, scoped, source/terminal/shared authority and lifecycle
tests. Exact-base quality ratchet, full Node/Python, typecheck,
licenses/build/package, Publication Guard, independent exact-HEAD full
diff review, protected merge/postmerge CI. No dependencies, gate,
production Vault, provider calls, installed plugin or #155 changes.

Implementation ownership:
- `GenerationTransitionOwner` retains the sole handoff and now owns the
  previous controller default view, weak membership and synchronous
  admission depth. Its depth scope is not a second view-authorization
  check; the original caller's ordered guards and exact downstream checks
  remain operative. Closing a view removes membership before effects and
  resolves the rerank owner only after the generation callback returns.
- `OptionalRoleAdmission` composes that owner with the existing role
  preparation, confirmation, cancellation and policy admission operations.
  It adds no mutable authority. Controller callbacks remain lazy and
  retain the shared retirement, source and publication predicates.
- Policy preparation and confirmation currentness checks remain in the
  controller for this slice; no new parallel policy or dispatch workflow.
  Their existing callback order, public defaults and Promise boundaries
  remain unchanged.
