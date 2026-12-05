# GC-05 residual — chat turn presentation workflow

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md) and
[GC-05 chat view](OKS-GC-05-CHAT-VIEW.md).
Exact base: `81344f1e9bc18bb0ed417b007a5437864b2686fa`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve SPEC CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP, ADR-0019/
0023–0027, SECURITY and SDD. Separate per-turn retrieved/draft/preview/
confirmation presentation orchestration from the ItemView layout and
subscriptions. Reuse ChatViewSession, ChatDom, chat-turn-render,
chat-presentation and retained controller contracts. No duplicate session,
history, credential, phase, timer, authorization or DOM ownership. The
workflow reads view-local DOM ports and the existing exact session/phase,
invokes controller through a narrow port and performs only presentation.
Keep original synchronous callback guard, token clearing, phase transition,
source/session/generation checks after awaits, exact preview and one-shot
confirmation, original history refresh and Promise/error boundaries.
Keep onOpen/onClose, subscriptions and DOM refs in ChatView; split composer
binding from layout without changing order, event guards or localization.
No product, scope, provider, source, dependency, gate, #155, production
Vault or deployment change. New classes <=250, files <=500, methods <=60;
no new debt. Test stale asynchronous preparation/confirmation and existing
native UI/retained chat/Basic regression. Run full Node/Python, typecheck,
exact-base quality, licenses/build/package, Publication Guard, independent
full pinned diff review and protected merge/postmerge CI. Residual view
size remains a GC-06 obligation, not a size waiver.

Implementation:
- `ChatTurnPresentation` coordinates the existing stage-specific rendering
  and exact controller commands using the same view-owned DOM, ChatViewSession
  projection and narrow live/retirement/refresh ports. No independent mutable
  phase, history, credential or authority. Keep synchronous token clearing
  and phase transition before invocation; retain exact preview reference and
  original post-await currentness checks, error and history refresh ordering.
- `ChatView` retains DOM references, scope selection, layout, subscriptions,
  lifecycle, existing history rendering and citation navigation. Composer
  binding is separated within the view, preserving construction order.
- Normalized ChatView 533->375 lines/file579->405; new presentation class
  199/file250; both have no methods >60. Existing ChatViewSession unchanged.
  Residual view class size remains subject to GC-06, not an accepted waiver.
- New synthetic DOM tests characterize late preparation, successful/failed
  stale confirmation, exact preview identity, one-shot click and token
  clearing under replacement session. Focused 242/242 before final fixture
  and translation wiring cleanup; final focused 158/158; typecheck and
  exact-base quality ratchet lint319/clones325/format6 unchanged,
  oversized26->25, zero violations.
