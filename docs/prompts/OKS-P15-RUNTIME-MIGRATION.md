# P1.5 — attachment runtime migration

Base: 552a6e034f26761b0921dab63ac17aacb0c94855. Parent #167; SPEC CAP-01/02/06/07/08/09/10/13/17; ADR-0023/0024/0025/0027.

Observed operational regression: unchanged source hashes permit reuse of attachment projections belonging to an older extraction build/runtime. Current evidence verification correctly rejects these records. Repair reconciliation, never relax verification.

Reuse the existing admitted attachment port and complete AttachmentIdentity (schema, profile, options, build, runtime). Obtain a run-local compatibility predicate once, through existing bounded runtime admission, before deciding reuse of persisted attachments. Keep Markdown-only startup independent of the runtime. Apply the same predicate to full audit, incremental selection and extraction skip; compatible originals remain reusable. Unavailable admission must fail closed for attachments without blocking Basic, cancellation must preserve existing publication fences, and startup must not claim ready before reconciliation. No new persistence schema, search pipeline, dependencies, limits, providers or scope authority.

Tests: persisted segmented old-to-new identity with unchanged source bytes, selective compatible reuse, same-identity restart, source integrity, hard scope, admission failure, cancellation/recovery and native evidence verification; focused and full regression, exact-base quality ratchet, package and isolated host. Independent exact-HEAD review and normal protected merge before controlled real update. Public evidence synthetic or sanitized only.
