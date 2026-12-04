# GC-03 — Policy and lexical-generation consumer adapters

Issue #200; parent contract [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-03.
Exact base: `e22f5436e01e471ea2eaf807ca7e630cd810bc2c` (#226).
Standard bounded PHASE_RUN, ITERATION profile; not GC-03 or initiative acceptance.

## Traceability and design

SPEC CAP-01/06–11/14/18; ARCHITECTURE standalone retrieval and scoped chat;
ADR-0018/0019/0023–0027; SECURITY and SDD. Reuse EligibilityEvaluator,
local-read-settlement, chat-scope, dense-corpus, evidence-verification and the
canonical lexical query. Extract stateless policy preview/evaluation workflows
and chat scope verification/retrieval. A single engine capture supplies exact
lexical generation identity and revision to the existing dense and chat
consumers after each consumer validates its selector. Chat retains its own
irreversible lease retirement and per-lease search/verify contention; dense
retains its existing currency contract. No shared mutable context, new
provider, index, reader, parser, generation cache or publication authority.

Policy consumes the existing engine admission, scope/seal observation,
revision and exact settlement capabilities. Reserve the same physical and
logical slots synchronously, retain error precedence and deadline semantics,
callback cuts, original reauthentication and physical drain. Keep the
source/provider and parser references bound to the engine. Preserve public
signatures and direct promise settlement; no additional async forwarding
boundary for chat or policy. Reuse the same generation predicate without
additional native scope observation. No admission or permission expansion.

## Validation and exit

Existing standalone, policy, revocable-engine-scope, hard-search-scope,
chat, dense, graph and publication suites. Add deterministic cross-role
regression: old chat/dense leases share the old generation, fail closed on
source reconciliation and never revive; successor chat, dense and Basic
search use one newly published generation and current original evidence.
Exact-base quality ratchet, typecheck, Node/Python regression, licenses,
build, packaging and required CI; independent complete exact-HEAD review
and normal merge/post-merge checks. No change to public API, quality gates,
dependencies, #155, deployment or production Vault.
