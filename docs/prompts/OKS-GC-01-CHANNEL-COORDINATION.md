# GC-01 residual — Basic, Graph and retained-session channel coordination

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01.
Base: `2bb09dd9c393cb917ba9c3a08cd82ecb1e9b8233`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H, ADR-0018/0019/
0023–0027, SECURITY and SDD. Consolidate residual channel-local coordination:
Basic request reservation/execution/navigation, Graph request/presentation/
navigation, retained session/turn identity and verified history/citation.
These are adjacent existing channels of the same controller facade. Reuse
BasicRequestOwner, GraphOperationOwner, ScopedChatOwner, RetainedChatSessionStore,
retained generation and existing execution/verification. Stable API delegates
remain compatible. No new state, cache, retrieval/lease, provider or admission
authority. Do not copy cross-role predicates or shared retirement state.
Controller retains shared admission/error precedence, source and Basic revision,
shared reset/reservation/retirement/publication, concrete abort-pin transfer,
runtime settings and terminal cuts. Read live authority via narrow ports,
preserve exact evaluation order, identity, default arguments and Promise
boundaries, synchronous reservation before callback and post-effect checks.
Retain existing owner probes. No broad service locator or runtime controller
imports. No gate/dependency/product/production Vault/installed plugin changes.

Target <=250 normalized class lines, <=500 runtime file, <=60 method, zero
new debt. Focused Basic/Graph/retained history tests including exact identity,
superseded navigation and reentrant reservation, source/terminal/role/policy
regression. Full Node/Python, typecheck, exact-base quality ratchet,
licenses/build/package, Publication Guard, independent full pinned diff review,
normal merge and postmerge CI. Record actual metrics and residual ownership.

Implementation ownership:
- `BasicSearchWorkflow` uses the existing BasicRequestOwner to reserve and
  execute lexical work and navigate exact results. The controller supplies
  ordered shared admission, reset and pump gates. Navigation retains the
  original callback argument arity and synchronous supersession checks.
- `GraphPresentationWorkflow` composes parse/reservation/execution and
  navigation over the exact existing GraphOperationOwner; the root owns
  shared authority predicates and concrete abort-pin transfer.
- `RetainedSessionWorkflow` uses the same RetainedChatSessionStore and
  ScopedChatOwner. It owns session/turn lookup and verified-history request
  coordination, not source or disclosure authority. RetainedGenerationWorkflow
  uses its exact live turn lookup. History and retrieval share the same slot.
- Normalized SearchController class 1679 -> 1477, file 1891 -> 1685.
  Basic workflow class/file 117/150, Graph 97/128, retained session 168/207.
  No methods over 60 lines in these classes. Common transaction and
  composition-root wiring remain; no residual exception granted here.
