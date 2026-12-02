# CQ-04A.3 — Canonical coverage count projection

Base: `ca9e7f1011169e3eb0a2f192da024cc5343f4771`. Issue #184.
CAP-06/07/10, AC-06/07/10; ADR-0023/0024/0025/0027, SECURITY and
CODE_QUALITY_STANDARDS. Reduce one normalized runtime clone candidate
in search/status.ts by sharing the same-owner coverage count projection.
Retain all seven explicit format keys, six explicit status keys, OCR unavailable,
nonnegative safe integer checks, missing-field behavior and metadata-only output.
The error-code allowlist is data, not duplicate runtime logic. Reuse the same
count sanitizer for source and record counts; no new dependencies, authority,
format support, API changes or modification of #155. Format the changed module.
Add synthetic characterization coverage for all formats, missing and malformed
counts, extra fields, and OCR spoofing; retain existing tests. No real Vault,
provider, installed plugin or release changes. Exit: fewer clone pairs, no new
or worsened quality debt, focused and full relevant regression, independent
exact-head review and required CI before squash merge.
