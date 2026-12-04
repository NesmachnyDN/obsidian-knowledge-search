# GC-01 residual — Local retrieval and navigation execution

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Exact base: `c90c05803e76656b00dbd226f389005de49e4cd5` (#233).
Bounded PHASE_RUN, ITERATION; final cumulative GC-06 remains open.

## Traceability and ownership

SPEC CAP-01/06–11/14/18; ARCHITECTURE Basic, Graph and scoped chat evidence;
ROADMAP 05E/06H; ADR-0023–0027; SECURITY, SDD and GC-00. Extract cohesive
execution of already admitted Basic request, Graph presentation and navigation,
scoped turn and verified history/local read into focused modules. Reuse
BasicRequestOwner, GraphOperationOwner, ScopedOperationLifecycle/ScopedRetrievalSlot,
RetainedChatSessionStore and verifyRetainedHistory; do not copy authority, state,
lease, session, credential or index. Controller retains common synchronous
reservation/reset/retirement, cross-role admission and source/Basic revisions,
currentness and publication cuts. Use exact operation and narrow ports only;
no general service locator or alternate source/provider path. Preserve callback
and await ordering, exact lease/config/generation and history checks, physical
settlement, error precedence, lexical/graph independence and stale navigation
denial. No new dependencies, gate, provider permission, #155, Vault or deployment.

## Exit

Focused graph-controller, chat-scoped-retrieval, source-revision-seal,
terminal-retirement-publication, shared-authority and standalone tests including
deterministic superseded/failed navigation or retrieval and reentrant publication.
Add or strengthen a negative control without weakening previous coverage. Full
Node/Python, typecheck, exact-base quality, build/licenses/package and Publication
Guard. Independent exact-head review and normal merge with four post-merge runs.
Record residual class and method sizes, not an overall acceptance or waiver.
