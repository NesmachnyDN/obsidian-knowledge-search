# GC-01 residual — optional evidence workflow composition

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-01(e).
Base: `6f216dd0bf7bd9c463442b5ab008e349ce03c57f`.
Standard bounded PHASE_RUN, ITERATION; GC-06 remains open.

Preserve CAP-01/06–11/14/18, ARCHITECTURE, ROADMAP 06H,
ADR-0018/0019/0023–0027, SECURITY and SDD. Consolidate the remaining
optional evidence preparation/policy/confirmation composition, exact
currentness predicates, and role-local logical revocation into cohesive
focused units. Reuse OptionalRoleAdmission, GenerationTransitionOwner,
OptionalEvidencePreviewOwner, ActiveEvidenceOperationOwner,
OptionalPolicyOperationOwner, existing prepare/confirm functions and
the single shared credential authority, policy gate and rerank profile.
Do not add second state, slot, policy, credential, consent or pipeline.
Use exact operation-specific narrow ports; no controller import at
runtime, no broad service locator, no mutable state bag.

Controller retains source/Basic admission, shared revision and engine
identity, common retirement ledger/waves, terminal and publication cut.
Maintain existing predicate/callback ordering, short-circuiting,
synchronous effects and Promise boundaries, default arguments, sequence,
one-shot consent and exact currentness rechecks. Preserve effect order
of logical revocation and deadline cancellation before physical abort;
shared abort pins and local role retries remain in existing ledger.
Keep test probes or migrate to the exact authoritative owner; no
weakening. No unrelated cleanup or changed public semantics.

Target <=250 normalized lines per new/expanded class, <=500 per runtime
file, <=60 per method, complexity <=15 and zero new lint/clone/size
findings. Document moved responsibilities and any remaining ones.
Use focused tests for stale role/credential/preview, reentrant provider
port and cancel/retirement, plus existing shared/terminal/source,
policy, optional evidence and scoped suites. Add deterministic small
probes on moved invariants, not oversized test modules.
Exact-base quality ratchet, full Node/Python, typecheck,
licenses/build/package, Publication Guard, independent exact-HEAD full
diff review, protected merge/postmerge CI. No dependencies, gate,
production Vault, provider calls, installed plugin or #155 changes.

Implementation ownership:
- `OptionalEvidenceWorkflows` composes existing preparation, policy and
  confirmation workflows over the original preview, active, transition
  and preparation owners, credential/policy/profile authorities. It has
  no new mutable authority; explicit callbacks read live host state and
  publish role-local outcomes. Shared admission and retirement ledger
  predicates remain controller-owned. Retained chat retains the same
  shared sequence and generator.
- `optional-evidence-currentness` contains ordered narrow-port checks;
  preserve exact null/undefined generation identity and repeated
  credential/preview/currentness reads across effectful callbacks.
- `OptionalEvidenceRevocation` executes the logical role cuts and
  transfers exact active operations to the existing common ledger.
  The controller retains physical execution, retry, shared reset and
  terminal publication, and never drains before both role cuts finish.
- Existing direct probes of controller slots and synthetic runner/profile
  substitution remain valid; no second slot or dispatch path.
