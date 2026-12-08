# Operational MVP runbook

This runbook covers the Linux desktop operational profile for the accepted local lexical/document search. It does not authorize a deployment by itself. Use it only after the candidate package, exact commit, independent review, required CI, target-Vault rules, resource preflight and rollback plan have all been verified.

## Runtime boundary

The installed Obsidian plugin ID is `oks-synthetic-evidence` (historical development ID). The ADR-0028 standard-asset package candidate contains `main.js` (including the static browser worker) and `manifest.json`. Earlier verified packages contain an additional `standalone-worker.js`; keep all three original files when backing up or restoring those versions. The local index and extraction derivatives are host-private application data outside the Vault. Source notes and attachments remain authoritative and are never modified by indexing, search, rebuild, uninstall or rollback.

Basic Markdown search requires no Python, model or network access. The practical document profile uses the separately admitted local extraction runtime configured for that workstation. It is local-only; it does not confer any AI-provider permission. Embedding, reranking and generation providers remain independently disabled unless a separate accepted profile explicitly enables them.

## Privacy-safe operational preflight

Before indexing an authorized real Vault, inventory it locally without emitting source names or content. Pass the target Vault's already-approved hard exclusions explicitly; the tool reports only aggregate counts and bytes by accepted format.

```sh
node scripts/operational-corpus.mjs inventory --vault-path /absolute/local/vault --exclude '<configured-excluded-root>'
```

After the accepted plugin is loaded, initial indexing is monitored through the same bounded Assistant CLI status surface; this does not create a second index or bypass Obsidian scope.

```sh
node scripts/operational-corpus.mjs wait-ready --vault <vault-name-or-id> --timeout-ms 600000
```

The wait deadline covers native CLI calls and poll delays. Exit 0 means settled ready, 6 means settled degraded, and 4 means unsuccessful readiness (including `READINESS_TIMEOUT`), even if the last observed status was degraded. A timed-out CLI call does not cancel the underlying host indexing job.

The operational tool must never be used to publish real source names, paths, excerpts or query text into repository/CI evidence. Retain deployment-specific reports only in the authorized local operational contour.

### Measured resource envelope

The P1.5 segmented store is bounded to 8 GiB including transient publication writes. The extraction cache is independently bounded to 4 GiB. Query-loaded postings and evidence-index sidecars are each limited to 16 MiB per source; evidence sidecars are limited to 96 MiB and read by authenticated ranges rather than wholesale during result materialization. A manifest is both published and loaded under the same 256 MiB limit. These limits were selected from sanitized real-corpus measurements with growth headroom; `INDEX_LIMIT` is an explicit admission failure, not permission to consume unbounded disk or memory. Verify adequate free disk before initial indexing or rebuild.

Shard hashes and individual evidence-record digests are authenticated lazily when a shard is queried; startup authenticates manifest identity, descriptors and sidecar shape/size. This avoids reading the entire multi-GiB derivative corpus on every restart while keeping queried evidence fail-closed.

## Build and package verification

From the exact accepted repository commit:

```sh
npm ci
npm run typecheck
npm test
npm run test:python
npm run build
npm run licenses
npm run package:standalone
npm run test:package
node scripts/standalone-package.mjs verify
```

Do not overwrite an existing package to make the package guard pass. Verify the package attestation and record the exact Git commit and package hashes before installation.

## Installation and update

1. Close or disable the old OKS instance before replacing package assets.
2. Back up the existing OKS plugin directory and OKS host-private derived state only. Do not copy, modify or delete Vault sources, unrelated plugin settings or synchronization configuration.
3. Install all assets from the exact independently accepted package under `.obsidian/plugins/oks-synthetic-evidence/` in the authorized Vault.
4. Enable the plugin in Obsidian and verify its status before enabling the optional document profile.
5. Configure only the locally admitted document runtime required for the accepted profile. Do not download models or enable cloud AI as part of this procedure.
6. Let reconciliation complete. A compatible generation is reused; an incompatible schema or extraction profile is rebuilt explicitly and reports that state rather than silently degrading.

An update must preserve a compatible index when index/extraction contracts are unchanged. A schema/profile change may require a rebuild. A source change must reconcile only the affected source while unchanged extraction results remain reusable.

## Basic search in Obsidian

Click the **Open OKS search** (file-search) icon in the left Obsidian ribbon, or use the existing **Open Standalone search** command. Both open the same search view. Enter a query and press Enter or Search; literal occurrence is the default, with ranked lexical terms available explicitly. To filter authored Properties, enable **Search & scope → Enable typed Properties filters** in Knowledge Search settings, then choose the property key (for example `project` or `status`), type, operator and value in the search view. The search view reports index readiness, generation, source counts, busy/paused state and available attachment coverage; a missing or degraded coverage report is not evidence that all documents were searched. Open a result to verify and navigate to the original source. AI is not required for this workflow.

## Status and Assistant CLI

The Assistant CLI is a bounded external adapter over the same installed Standalone API and index used by the UI. The Vault selector is the Obsidian Vault name or ID, never a filesystem path.

```sh
node scripts/oks-assistant-cli.mjs status --vault <vault-name-or-id>
node scripts/oks-assistant-cli.mjs search --vault <vault-name-or-id> --query '<authorized-query>'
node scripts/oks-assistant-cli.mjs search --vault <vault-name-or-id> --query '<authorized-query>' --match terms --limit 10
```

Use `--where`, `--folder`, `--format` and bounded output options as documented in `docs/standalone-api.md`. Inspect the returned native status, generation, coverage, omissions and typed errors. `degraded` is not equivalent to a failed query, and no-result is not proof that the Vault contains no relevant knowledge.

AI assistants should use OKS as the preferred first retrieval step, then open the minimum set of authoritative originals needed to verify material evidence. Fall back to an authorized local search only when OKS is unavailable, incomplete for the requested format or explicitly reports insufficient coverage; disclose that fallback in the work record.

## Search scope and hard exclusions

OKS consumes the target Vault's existing native ignore/search scope and its accepted hard-scope policy. Hard-excluded paths are excluded before extraction and indexing, not merely filtered after ranking. Do not add a second project-specific scope authority or invent Properties for OKS. Project/status/Properties/folder/format filters use the existing authored metadata and canonical retrieval predicates.

After a scope change, verify status, generation and negative queries for excluded material before treating the index as ready.

## Rebuild and recovery

Use rebuild only for an incompatible index/extraction contract, diagnosed corruption or an explicit operational recovery. Do not rebuild merely because Obsidian restarted or a query was repeated. A normal restart must authenticate and reuse the compatible current generation and extraction cache.

The generation store publishes atomically and retains authenticated rollback state. A corrupt or incompatible current generation fails closed and either uses an authenticated compatible recovery path or requires reconciliation. Never edit generation files manually.

## Diagnostics for incomplete indexing

Check, in order:

1. index status and generation identity;
2. source and format coverage counters;
3. explicit `partial`, `empty`, `failed`, `unavailable`, OCR-required or resource-limit diagnostics;
4. hard-scope exclusions;
5. admitted local extraction-runtime identity;
6. available disk/RAM and typed resource errors;
7. restart reuse and whether only affected sources are being reprocessed.

One malformed or unsupported attachment must not block search over the remaining ready corpus. Do not hide incomplete coverage by removing a problematic source from acceptance data.
`ATTACHMENT_UNAVAILABLE` means the attachment route itself is unavailable; document-specific failed/unsupported extraction with a live route is reported as `EVIDENCE_INCOMPLETE`. Both keep the index visibly degraded without misrepresenting the underlying cause.

When native runtime admission cannot be established, reconciliation retains authenticated, unchanged attachment projections but excludes their evidence from search and navigation until current admission succeeds. Coverage marks the retained attachments unavailable, not ready. Markdown remains usable; modified, deleted or excluded originals cannot reuse obsolete projections. Recovery rechecks the exact runtime identity and source bytes before reusing a retained projection. Confirmed host resource pressure permits a demand-driven retry no sooner than the existing 30-second audit interval. A configuration refusal is terminal for that port; an ambiguous worker refusal permits one retry. There is no background retry timer or lower resource guard. Inspect RAM, disk and configuration before restarting or rebuilding; do not rebuild just because admission was refused.


## Zero cloud inference cost

The operational local lexical/document profile does not require embeddings, reranking, generation or cloud synchronization of derived indexes. Keep all AI-provider roles disabled for this profile. Offline acceptance must show local indexing and search continue without provider requests. Development-tool usage is separate from plugin runtime inference cost.

## Rollback

1. Disable the new OKS instance.
2. Restore the backed-up OKS plugin assets and, only when compatible with that version, its backed-up host-private OKS derived state.
3. Re-enable the prior plugin and verify status/search against read-only known cases.
4. If derivative compatibility is uncertain, restore the prior package and rebuild its derivatives; never restore or rewrite Vault sources as part of plugin rollback.

Keep the rejected candidate package/evidence separate for diagnosis. Rollback must not change unrelated plugins, Vault content, metadata model or synchronization settings.

## Native-document recovery boundaries

For the Linux native-text operational profile, bounded tolerant parsing must remain explicit rather than silently widening trust:

- DOCX external hyperlinks remain inert metadata. External image and attached-template relationships may be removed only from an in-memory parser copy after archive/relationship preflight; the original source is never modified or dereferenced and the result is `partial` with `external-docx-reference-unrepresented`. External OLE objects and unknown active relationship kinds remain fail-closed.
- Native-text PDF accepts finite page geometry up to 8192 points per dimension. The stricter structured/OCR profiles retain their own bounds. A typed strict-parser `PdfReadError` may retry once with the pinned non-strict reader, still under the same page/source/resource bounds, and records `pdf-xref-repaired`; encrypted documents and geometry beyond the admitted bound remain failed.
- PPTX keeps macro-enabled/active package content fail-closed. Missing, zero or duplicate authored shape identifiers do not authorize invented source IDs; text may use a deterministic structural `shape-order` locator and is marked `partial` with `noncanonical-slide-shape-identity`.

These recovery paths do not fetch external targets, execute embedded content, alter original files, relax archive/XML limits, or claim complete representation.

## Operational limitations

The accepted practical profile claims only formats and extraction coverage proven by its exact acceptance evidence. OCR, embedded objects, formulas evaluated at runtime, image semantics and unaccepted platform profiles are not implied. Partial extraction and typed unsupported/unavailable states remain visible. Exact support and measured resource/latency figures belong to the acceptance report for the exact release candidate, not to this stable procedure.

### Markdown Properties compatibility update

The Basic local-search Markdown projection admits indentationless flat YAML lists and bounded nonempty folded scalar continuations emitted by Obsidian. The stricter original-source processing-policy and graph completeness checks remain unchanged; Basic metadata recognition is not authorization for AI processing or external transfer. Existing Markdown v1 projections are refreshed once as v2 during reconciliation, while compatible attachment descriptors and extraction cache entries are reused. Subsequent unchanged restarts must retain the new generation without re-extraction.

Basic scalar resolution recognizes YAML 1.2 core boolean/null and finite numeric spellings in the supported flat subset. Ambiguous legacy leading-zero integers, nonfinite values and unsafe integers are rejected rather than silently converted to strings. Quoted values remain strings. The original strict processing-policy grammar is unchanged.
