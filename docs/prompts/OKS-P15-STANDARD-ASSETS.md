# P1.5 — Standard-asset autonomous core packaging

Base: `5afaddb550d7a90c70001eb282f80572865ecbf3`; issue #107; parent #167.
Standard bounded SDD slice (no aggregate review). ADR-0028 and ROADMAP P1.5/06F.1;
CAP-15/AC-15, CAP-16/AC-16 and existing Gate A (CAP-01/06/07/08/09/10).

Embed the reviewed browser worker as static build output in main.js using existing
esbuild, with deterministic source digest and unchanged 128 KiB worker limit.
Keep Blob Web Worker, message validation, deadlines, lifecycle, canonical
parser/index/evidence identities and host APIs. Eliminate runtime disk worker
loading; no new dependencies, runtime, egress, fallback, or source writes.
Reuse descriptor-bound package attestation; reject missing/extra/tampered
assets and verify two-asset install. Keep historical three-asset evidence and
test upgrade/rollback with a separately verified exact legacy package.
No attachment format, provider, OS or release acceptance in this slice.

Validation: exact-base ratchet, typecheck, Node/Python suites, licenses, build,
package tests, independent rebuild comparison, synthetic isolated real Linux
Obsidian UI/CLI offline lifecycle, transition with unchanged generation and
source hashes, removal. Negative tests: empty/oversize/corrupt worker,
unexpected package asset and missing main, worker failure/cancellation, legacy
asset ignored. Record actual commands/evidence/limitations; no real Vault access.
Draft PR, independent exact-HEAD review and required CI before squash merge;
verify post-merge CI. Keep #107 open for remaining platform/delivery gates.
