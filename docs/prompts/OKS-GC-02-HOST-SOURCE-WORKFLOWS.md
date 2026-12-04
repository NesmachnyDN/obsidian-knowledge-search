# GC-02 residual — host source-bound read workflows

Issue #200; parent [GC-00](OKS-GC-00-DECOMPOSITION.md), GC-02.
Exact base: `09a9b24d8dda5cb24591f953ac3bc6bd3a80433f` (#239).
Bounded PHASE_RUN, ITERATION; cumulative GC-06 remains open.

## Ownership and scope

SPEC CAP-01/06–11/14/17; ARCHITECTURE, ADR-0023–0027, SECURITY,
SDD and GC-00. Extract local policy preview, AI evidence verification,
policy input composition and editor-bound chat opening from the plugin
composition root. Reuse the canonical BoundedVaultReader, StandaloneEngine,
SearchController, constructPolicyHostState, verifySpan, editorChatScope
and HostPresentation. Stateless adapters only: no reader, controller,
operation slot, session, provider, permission or state duplication.
Use narrow source/host callbacks; preserve exact identity and order
of source/operation/configuration checks, typed denial, policy snapshot,
physical read, finally release, editor text/selection pin and post-layout
publication. Legacy marking preview must deny before obtaining host
capability. No production activation, source write, change to #155,
dependencies, deployed plugin, Vault or security/quality gates.

## Exit

Focused native host lifecycle, policy preview, scope, source proof and
chat presentation suites; deterministic tests for stale operation after
read, release of exact operation and denied legacy host access, and
editor capture supersession before presentation. Full Node/Python,
typecheck, exact-base quality, build, licenses, package and Publication
Guard. Fresh independent exact-HEAD full-diff review, Ready/CI/merge
and four postmerge runs. Record actual normalized sizes; no cumulative
acceptance or size waiver.
