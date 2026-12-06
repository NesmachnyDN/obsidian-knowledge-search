# OKS GC-00 — God-class responsibility decomposition

Status: candidate DOCS_ONLY execution contract, not implementation acceptance.
Issue [#200](https://github.com/NesmachnyDN/obsidian-knowledge-search/issues/200).
Audited baseline: `87bcbb4e8075c136ee3a0c757e851c0dde69db4d` (#199).
Authority: [SDD](../development/SDD.md), [engineering quality](../development/CODE_QUALITY_STANDARDS.md),
[SPEC](../SPEC.md), [architecture](../ARCHITECTURE.md), [roadmap](../ROADMAP.md),
[reuse](../REUSE.md), [security](../../SECURITY.md), ADR-0023–0027.
This contract does not modify product requirements, roadmap priorities, gates, dependencies
or accepted runtime behavior. Protected executable changes require independent acceptance
and merge of this document first. #155 is an unchanged historical draft.

## Current baseline and decision

The accepted history is #158 (77ed64c), #159 (9a1e706), #162 (911b45a),
#163 (c9e4cf8), #164 (4f33233), #165 (10efa1c), #199 (87bcbb4).
The earlier ADR-0026 design and P0 ownership/hard-scope acceptance remain authoritative;
do not reimplement or repeal them. Recheck exact current base for each slice.
The ADR's historical candidate line numbers are not current source locations.

Normalized class spans measured with installed Prettier 3.10.1 configuration and
its babel-ts AST; fields/methods are declared property/method nodes, excluding
constructor parameter properties. All 7 classes over 500 lines are in scope.
Physical source anchors below refer to the audited SHA, not normalized line numbers.

| Class | Class / file lines | Fields / methods | Methods >60 |
|---|---:|---:|---:|
| SearchController | 4028 / 4497 | 51 / 158 | 13 |
| SyntheticEvidencePlugin | 1827 / 1922 | 43 / 53 | 5 |
| StandaloneEngine | 1678 / 1783 | 26 / 44 | 7 |
| NewMaterialTracker | 944 / 1017 | 17 / 30 | 4 |
| ApiDenseHost | 737 / 856 | 12 / 23 | 3 |
| ChatView | 698 / 731 | 29 / 31 | 4 |
| BoundedVaultReader | 603 / 727 | 2 / 26 | 3 |

Runtime TS class inventory: 73, 22 >250, 7 >500. Python engine AST
(physical lines): 37, none >250. Additional TS candidates screened by
method families: SearchView (488, DOM/host UI); AdvancedRetrievalStore (460,
generation persistence); AdvancedIngestRunner (436, process/job retirement);
NativeLifecycleOwner (435, exact lifecycle coordinator); DurableLifecycleLedger
(422, durable compare-and-commit); AdvancedRetrievalManager (414, retrieval
lifecycle); ProcessingPolicyHost (399, policy snapshots/evidence);
DenseUiController (353, view/operation state); SegmentedGenerationStore (337,
segment publication); EligibilityEvaluator (332, evaluation and drain);
SearchSettingsTab (323, settings presentation); AdvancedHealthBridge (291,
health/process lifecycle); PolicySettingsEditor (272, policy presentation);
DenseMachine (269, machine operation admission); GenerationStore (260,
generation persistence). These are not automatically God objects: review
adjacent touched owners for actual responsibility conflicts, rather than
expanding to a global cleanup. This screening is not a size exception or
full final architecture acceptance.

Local Oxlint against plugin/src at this base: 210 diagnostics, 163 complexity
and 23 function-length findings, no import-cycle diagnostics in this run.
File-level complexity findings in controller/main/engine/tracker/dense host/
chat view/source: 25/7/7/5/4/0/2. These are raw-source lint observations,
distinct from normalized AST sizes; exact-base ratchet must still run per
executable candidate. Runtime tests have not been executed for this design.

Alternatives:
- Keep and tune individual methods: lowest migration cost, but leaves unrelated
  Basic, role, chat, source and presentation change reasons in the same class.
- Responsibility-owned composition (selected): move cohesive operation state and
  its transitions together, retaining narrow authority capabilities and exact
  publication cuts. Medium migration risk; characterize before moving.
- Replace engine/host or generic lifecycle framework: rejects proven reuse,
  expands scope and adds competing authorities. Not justified.

## GC-01 — Controller protected ownership design

Source: plugin/src/search/controller.ts:155–2380. The stable controller and
StandaloneApi remain existing host/API entrypoints, but not a common mutable
state bag. Public signatures, error codes, synchronous callbacks and their
ordering, navigation and API validation remain compatible (CAP-01/06–11/14/18).

| Existing state and evidence | Target responsibility / owner |
|---|---|
| engine, enabled, paused, error; sourceRevision/sourceSeal, sourceDrains/sourceDrainFailed; observeSourceScope, sourceIdentityCurrent, sourceAuthorityCurrent, captureSourceAuthority, advanceSourceAuthority (212–341) | One controller-local source authority owns engine binding and source identity, logical seal, exact source drains and their failure. Observer identity is NOT admission. |
| retirement, pendingHostRetirement, sharedResetDepth, revokingSharedAuthority, runtimeSettingsChanging; reserveRetirementPublication/completeRetirementPublication (530–610), enqueue/drain/transitionSourceRetirement/resetSharedState (669–807), executeRetirement (2097+), sealTerminal/dispose (2346+) | One retirement/publication authority owns existing pin list, bounded waves, hook reservation and terminal cut. Keep coupled transition predicates together; no second registry or state copy. |
| revision, pending, active, lastQuery; search (813), pump (1719), Basic portion of resetSharedState, control/open/openRelatedCard (2277+) | Basic request owner owns latest reservation, exact revision and lexical result admission. Keep source revision independent. Basic navigation uses current exact result/source, not AI role state. |
| graphOperation; graphSearch (832), graphCurrent/openGraphEvidence/revokeGraphOperation (883–948) | Graph operation owner, exact presentation token/abort/lease, graph result/navigation only. Reuse standalone graph projection. |
| scopedRetrieval; beginScopedRetrieval (1566), revoke/release (1686+), startScopedChatRetrieval and retained-turn binding (949–997) | Scoped retrieval owner: exact active scoped turn, async read, cancellation and physical release. The retained-session owner receives opaque turn identity, not an independent retrieval slot. |
| retainedSessions; open/close, history compatibility and citation verification (952–1118), retained classification/preview/confirmation/credential (1123–1565) | Retained chat session owner owns session/turn identity, bounded history and lineage; move pure history/payload construction to stateless modules. Separate generation workflow only when it can own the exact draft/preview/active role without duplicating session state or credential gate. |
| prepared, previewTimers, activeEvidence, generationTransition*, generationPolicyPreparation; preparePolicyEvidence (1786), currentPreview (1863), prepareEvidence (1993), cancelEvidenceState (2113), confirmEvidence (2175) | Optional evidence operations owner(s): per-role exact preview/timer/active operation, logical grant revocation and physical settlement. Reuse generationCredential, generationPolicyGate, rerankProfiles, disclosure and deadline modules. No optional gate on Basic. |
| localPolicyPreview (312–332) | Source-authorized read-only preview owner; engine retains physical parser slot. No provider authorization from preview. |
| listeners, evidenceListeners, notificationVersion, waveAdditions, quarantined; addObserver/drainNotifications (403–517) | Observer dispatcher owns listener membership, pending notification, wave budgets and quarantine. It consumes committed snapshots, cannot authorize, clear pins, retry hooks, or release slots. |
| state (351), status/snapshot/evidenceOperationStatus (376–402) | Compose read-only UI projections from authoritative per-role and Basic snapshots; no duplicated mutable UiState. Return existing defensive copies and enforce source observation. |

### Contract boundaries and sequencing

Names in this map describe roles, not mandatory classes. Prefer existing
modules, typed local functions for pure calculations, and narrowly scoped
owners only where independent state warrants them. Keep one composition root
for collaborators; never pass the controller, all its private fields, or
a general service locator into extracted owners. Define small structural
ports alongside neutral contracts; no runtime owner imports of controller,
no circular imports. An owner may read only the required authority
predicates/immutable capture and publish exact results through an explicit
operation-specific callback. Cross-owner callbacks are synchronous where
currently synchronous; never insert an await between validation and commit.
No generic event bus, state framework, inheritance or parallel pipeline.

The common source/retirement authority may be split into cohesive internal
source-seal/drain and retirement-pin/publication units only if there is one
explicit transaction owner for their shared cut, no externally writable
phase flags and no duplicate authority predicates. Existing public
controller orchestrates attach/configure/control/invalidate/terminal
transitions. Move state together with its writers; all callers of the old
fields must use the authoritative operation. Do not retain shadow flags
for convenience. An operation owner exposes a bounded enumeration of its
exact live abort owners to the existing unique-owner admission calculation;
no new registry. Revocation transfers the exact existing pin to retirement
before effectful abort; physical owner stays until its own settlement.
Keep the capacity/overflow limits, deduplication and existing retry rules.

Preserve resetSharedState semantics: reserve new Basic work and increment
revision before callbacks; clear history only for actual source/runtime/
provider/host authority loss, not an ordinary Basic request; revoke old
visible rights before abort; nested replacement cannot overwrite the latest
reservation; dispatch waits for outer synchronous cut. Only current owner
may settle or publish. Source seal is passive and non-revivable.
Preserve separate source/Basic revisions, generation, hard scope, captured
engine identity and exact operation/view/session identity; recheck after
every effectful port/await and immediately before dispatch or publication.
Do not infer admission from observational identity.

Preserve ADR-0026 pin outcome matrix: logical seal first across siblings;
actual dispose retries previously failed nonrunning pins once, not those
running at the disposal cut. Abort signal change, callback throw, late
promise resolution or observer notification cannot erase failure. Terminal
failed pin stays retained; stable sanitized diagnostic once. Shared hook
reservation consumed exactly once, outermost synchronous owner only;
terminal observation after eligible attempts return, not proof of physical
drain. Source callbacks have their own bounded wave and terminal-skip
semantics. Existing async source/engine/storage/credential close barriers
remain with their resource owners. Independent optional failures do not
block Basic where no real shared dependency exists; shared source/drain/
hook/resource failures still fail closed. No observer-triggered retry.

Proposed order: (a) characterize and extract notification dispatcher and
pure projections; (b) source/retirement authority plus its narrow ports,
preserving existing shared cuts; (c) Basic and Graph owners with exact
reservations; (d) scoped turn and retained-session owners; (e) role evidence
operations and remaining controller facade. Combine adjacent substeps
into a bounded independently reviewed PR where the invariant would
otherwise be split. Before each substep map all field writers/readers,
constructor ports, synchronous reentry and test probes on that base.
For each removed/moved method show the new authoritative owner and
invariant; test-only private-field introspection may be migrated to the
new exact owner, never removed or replaced by weaker observable checks.

Required regression: source-revision-seal, terminal-retirement-publication,
graph-controller, chat-scoped-retrieval, plugin-lifecycle, hard-search-scope,
policy-2e*, policy-3a and rerank/generation suites. Add deterministic
before/after tests for nested reset/dispose/observer, before/after-signal
abort failure, seal-only followed by disposal, terminal final failed pin,
late completion and successor slot, same source different Basic revision,
current retained history across ordinary Basic, forged owner/session,
scope change at publication and provider zero-dispatch/credential
exclusivity. Check actual suite names and coverage on current base.
No tests using real Vault or external provider.

## GC-02 — Host composition

Source: plugin/src/main.ts, class starts 96. onload (374–556) mixes
registration and lifecycle; queueSettings (775–909) owns ordered
settings transactions/persist/rollback, close/handoff checks; Advanced
methods (982–1287), standalone startup (1294–1508), native scope
(1306–1389), dense attach/close (1509–1601), stopStandalone
(1602–1692), lifecycle owner (1693–1853), onunload (1878+).

- Composition root: Obsidian lifecycle, registration and explicit dependency
  wiring; keep public plugin API and existing host adapters. Reuse
  host-commands/host-source-events, settings modules, native exclusions,
  NativeLifecycleOwner, DenseUiController/Machine and Advanced managers.
- Settings transaction owner: one queue, current settings/revision and
  interruption state, persistent commit/rollback. Narrow ports for
  exact runtime retirement and view refresh; no storage/reader authority.
  Snapshot proposed settings, finish authorized retirement, check revision
  and unload before publication; failure retains prior safe state.
- Standalone host lifecycle owner: reader/engine pairing, startup revision,
  native scope capture/retirement and storage handoff; one current instance.
  Optional dense, Advanced and legacy lifecycle adapters keep their own
  existing resource owners, use explicit shared close fences, and cannot
  publish a second engine or independently acquire storage.
- View and command adapters: openSearch/openChat, chatOpenEpoch,
  registration and presentation; no source or credential authority.
- Separate policy host input construction/verification from configuration;
  preserve existing shared credential/gate, Advanced/Dense exclusion,
  pre/post checks and read-only legacy route. No new universal manager.

Preserve sibling seal order, exact native matcher, settings queue semantics,
reload/unload, failed drain handoff, prior shutdown and storage ownership.
Characterize plugin-lifecycle, native-scope, settings, Advanced and dense
machine tests; include reentrant unload/settings, startup race, failed
close, superseded view, and no new provider activation.

## GC-03 — Standalone engine

Source: standalone/engine.ts:103–1779. generation/segmentedStore, state,
revision/pending/work/publishing (104–140); start/change/schedule (244–377);
localRead/localSettlement and policy (378–751); graph scope/operation
(752–1051); reconciliation/publication (1052–1265); dense/chat
(1266–1473); search (1474–1649); verify/navigation and close (1650+).

- One generation/reconciliation owner holds current generation, pending
  paths, publication, revision and uncertainty. Reuse engine-state,
  reconciliation-inventory/extraction/publication, segmented-generation
  and storage; expose immutable captured generation and exact
  currentness check, not a second cache/pointer. Atomic commit and
  recovery remain with existing store; no shadow generation.
- One local read/settlement owner for actual shared reader/parser claims;
  reuse scope and cancellation, reserve before dispatch, release only
  exact physical promise after drain. Hard scope remains the same
  immutable/revocable lease and reader. Do not split this barrier per role.
- Lexical query execution receives captured generation, currentness,
  scope and reader capabilities; reuse lexical-candidates/scoring,
  search-response/evidence-verification; preserve ranking, bounds,
  filters, source proof, metadata, related card and result semantics.
  No independent lexical index or alternate retrieval.
- Graph-specific configuration/cache/revision and projection remain
  separate from lexical/AI state; reuse graph-*; same generation
  and source proof, bounded local lease. Chat scope/dense corpus/
  policy operation adapters reuse chat-scope, dense-corpus and
  policy hosts, not their own read authority. Keep exact lease checks
  after awaits, freshness and settlement; pure projection modules
  should own no live state. Engine facade coordinates start/stop/
  change/search and delegated narrow ports; close all actual owners.

Verify standalone, revocable-engine-scope, standalone-scope,
standalone-publication-interruption/recovery, standalone-graph,
dense-corpus, practical-formats-standalone, standalone-metadata,
policy suites and CLI/package tests. Test pointer publication crash,
source changes mid-reconciliation, blocked parser settlement, old
generation/graph rejection, exact local slot release, and unchanged
lexical/attachment/Properties evidence. No new indexing backend.

## GC-04 — Lifecycle and dense host

NewMaterialTracker, ai/new-material-tracker.ts:74–1017.
exact map, epoch/context, sequence, sealed/opened, baseline/restore/
admission guards and revision remain one exact lifecycle owner. Existing
LegacyCreationEvidence stays separate and cannot grant durable admission;
ADR-0023 keeps historical marking dormant. Baseline preview/confirmation
(401–695), durable restore (696–801), live transition (802–1012) and
observation (314–400) have distinct workflow change reasons. Extract
pure admission plans and proof/projection functions first, reuse
lifecycle-observation, lifecycle-restore-projection,
lifecycle-transition-projection, ledger and lock. Workflow adapters
may orchestrate ledger operations via exact compare-and-commit
capability; no mutable map exposure, second epoch or unchecked setter.
Reserve existing admission/restore guard before awaiting durable commit,
recheck exact context/owner/revision before applying, preserve
failure/retirement and existing CAS authority. Verify lifecycle ledger
baseline/transition, baseline guard, native-lifecycle-owner and
descriptor-lifecycle-equality tests; stale epoch, wrong owner,
duplicate restore, failed/late commit and seal must remain denied.

ApiDenseHost, ai/dense-host.ts:120–856. Owns revision/disposal,
policy attempt, preparation/preview, source retirement and current
result. prepareExact (429–583), verifyMachineResult (584–650), confirm
(651+) mix planning/verification and attempt lifecycle. Separate
immutable request/preview planning and result verification using
dense-authority, dense-generation, dense-retrieval and evidence
helpers. One attempt owner retains exact attempt/credential/stamp,
expiry, retired/inFlight/completed and physical claim; external
credential authority and policy gate remain shared existing owners.
Host facade performs admission/close and delegates; no alternate
consent/admission or retry path. Preserve policy key/payload exactness,
credentials revoke before effectful callbacks, current source/generation,
bounded dispatch and actual release. Verify api-dense-*,
dense-machine/ui, semantic-corpus-policy and policy suites, including
forged preview/result, source retirement during confirmation,
credential invalidation, stale storage, provider denial and late result.

## GC-05 — Chat and bounded reader

ChatView, search/chat-view.ts:34–730. Existing NativeChatStateMachine and
ChatDom, chat-layout, chat-presentation, chat-turn-render,
chat-native-scope are reuse seams. View owns DOM nodes, event binding,
translation and onOpen/onClose. Extract view-local session/turn
coordination from retireTurn/resetSession/pin/live (105–174),
observeController/reconcileHistory/retrieve (302–402), classify/prepare/
refreshHistory (489–636); controller remains authority for retained
history, exact owner and scope. View-local coordinator may hold opaque
session/turn handles, fingerprint/revision, timer and projected phase
but not a second authoritative history or credential. Render functions
consume immutable authorized snapshots and narrowly scoped actions;
no direct provider calls or direct file read. Preserve native scope
selection, history/coverage, current UI/UX, locale, accessibility,
unsubscribe/cancel/cleanup and late DOM rejection. Reuse existing
presentation and state components before creating new owner. Confirm
protected GC-01/05 contracts before code. Verify chat-native-state,
chat-presentation, chat-scoped-retrieval, plugin-lifecycle and synthetic
native chat host tests, including close/reopen, stale callback/selection,
history compatibility, retained citation and Basic independence.

BoundedVaultReader, standalone/source.ts:109–710. Only one reader owns
authenticated root/descriptor and hard scope retirement/drain. open/
openWithScope/openScoped, checkScope/rootCheck, readScopedOriginal and
readDescriptor remain the trusted path; do not make a new open/read
capability or export raw descriptors. Separate inventory traversal and
version-hint computation from proof construction using source-proof/
source-contracts, with narrow reader-owned admission and validation
ports. completeMarkdownInventory/walkSupportedMarkdown (279–454)
capture exact inventory and bounds; readVersionProof/readLifecycleProof/
readVerifiedOriginal (527–589) produce immutable derived proof from
same exact verified read, no path re-open, no independent root.
Any helper with I/O runs inside existing scoped physical lease and
rechecks root, scope, identity and bounds before/after await, retains
descriptor-relative checks, finally close and retirement drain. Pure
proof constructors accept only verified input. Preserve traversal/
symlink/replacement, resource limits, descriptor identity/hash and
revoked-read denials. Verify source-envelope, source-contracts,
descriptor-lifecycle-equality, hard-search-scope, standalone and
revocable-engine-scope tests, including concurrent retirement and
descriptor replacement. A single cohesive security owner can justify
retained size only after actual decomposition alternatives and
independent exception review; no blanket exception.

## Delivery and acceptance

GC-00 docs only, independent exact-HEAD review and normal merge.
Then standard PHASE_RUN bounded GC-01 through GC-05 contracts/slices
in dependency order; independently admissible host/reader work can
advance when protected code is unchanged and no writer conflict.
No historical #199 aggregate exception carries forward. Each slice
has one active writer, current develop, reuse and ownership map,
characterization/negative tests, exact-base quality ratchet, applicable
regression, build, CI, independent complete diff review and normal
merge; record post-merge CI and actual checkpoint in #200. Do not
merge an incomplete review or weakened gate.

Maintainer GC-06 scope clarification (2026-12-06): conclude the extensive
decomposition with a bounded cumulative architecture acceptance. Remediate
material responsibility/ownership, security, correctness or newly introduced
engineering defects; do not mechanically split cohesive composition roots
or exact state owners to reach size targets. Preserve the numerical targets
and exact-base ratchet without any gate changes. Classify remaining findings
as BLOCKER, REQUIRED, ACCEPTABLE RESIDUAL, DEFERRED or REJECTED REFACTORING.
Specific residuals require independently accepted responsibility, alternatives
and actual validation evidence. Legacy producer-side lifecycle retirement is
a separately decided migration, not a GC-06 activation/removal task.
See [GC-06](OKS-GC-06-FINAL-ACCEPTANCE.md) for the bounded final audit contract.
Historical debt outside this scope remains incremental work.

GC-06: rerun normalized class/method/file inventory and complexity,
cycles, clones and exact-base quality, compare actual responsibility
and state/ownership edges; preserve all public contracts and
security/behavior evidence. Goals <=250 class, <=500 runtime file,
<=60 method, complexity <=15; no new or increased debt. No new
oversized class, God service, shared mutable context, shadow state or
parallel pipeline. Any exception requires exact remaining responsibility,
alternatives, test evidence and independent review, not a line-count
waiver. Full Node/Python regression, typecheck, build, package,
licenses, security/dependency/architecture checks, quality ratchet,
independent exact-head cumulative acceptance and successful post-merge
CI. Only then close #200. No deployment, real Vault access, runtime
dependency changes or provider calls. No claim of release/profile
acceptance from this refactor.
