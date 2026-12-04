# GC-05 — Native chat view responsibilities

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-05.
Exact base: `3678d62781393670b97704b81c07f3859db99af2` (#230).
Standard bounded PHASE_RUN, ITERATION profile; cumulative acceptance remains GC-06.

## Traceability and ownership

SPEC CAP-01/06–11/14/18; ARCHITECTURE retained chat and native UI;
ROADMAP conditional AI gates; ADR-0019/0023–0027; SECURITY, SDD, GC-00.
Keep SearchController as sole scope, session, turn, history, credential and
provider authority. Separate view-local opaque session/turn coordination,
revision/fingerprint, timer and projected phase from DOM construction and
rendering. Reuse NativeChatStateMachine, ChatDom, chat-layout, chat-presentation,
chat-native-scope and chat-turn-render. No shadow history or mutable state bag;
retain a single presentation history projection and exact coverage metadata.
Keep onOpen/onClose, subscriptions and DOM ownership in the view. Preserve
synchronous retirement before callbacks, exact observer identity vs admission,
read cancellation/session close, stale callback/selection rejection and all
post-await currentness checks; no new await between validation and publication.
Preserve scope, localization, accessibility, classification, one-shot consent,
retained citation navigation and ordinary Basic independence. No changes to
controller, main, provider, source, public contract, #155, dependencies, gate,
production Vault or deployment.

## Validation and exit

Local exact-base quality ratchet, typecheck, Node full regression including
chat-native-state, chat-presentation, chat-scoped-retrieval, retained-chat-session-owner,
plugin-lifecycle and synthetic native chat host tests. Add focused deterministic
negative regression for close/reopen or stale callback during pending read.
Python, build/licenses/package and Publication Guard. Fresh independent
complete exact-head review; Ready, required CI, merge and 4 post-merge CI.
Report normalized file/class/method sizes, remaining deviations explicitly;
no blanket exception. Reader slice follows.
