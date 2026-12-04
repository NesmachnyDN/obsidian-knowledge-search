import { resolve } from 'node:path';
import type { TFile, WorkspaceLeaf } from 'obsidian';
import { ModelError } from '../advanced/model-protocol';
import { readSource, trustedVaultRoot } from '../advanced/source';
import type { AdvancedEvidenceHit } from '../advanced/retrieval';
import { legacySourceRouteAdmitted, type LegacyAdvancedPort } from './legacy-advanced-routes';

export async function openLegacyAdvancedHit(
  hit: AdvancedEvidenceHit,
  readHost: () => LegacyAdvancedPort,
): Promise<void> {
  if (!legacySourceRouteAdmitted()) throw new ModelError('MODEL_UNAVAILABLE');
  const host = readHost();
  const sourceCurrent = host.captureSourceCurrent();
  const path = hit.vaultRelativeReference,
    file = host.app().vault.getAbstractFileByPath(path);
  const adapter = host.app().vault.adapter;
  if (!host.isFile(file) || !host.isAdapter(adapter) || !sourceCurrent())
    throw new ModelError('SOURCE_STALE');
  const authorized = () =>
    sourceCurrent() &&
    host.settings().ingestion.enabled &&
    host.app().vault.getAbstractFileByPath(path) === file &&
    file.path === path;
  await host.retrieval.verifyHit(hit, path, authorized);
  const root = await trustedVaultRoot(resolve(adapter.getBasePath()));
  const source = await readSource(root, path);
  if (source.sha256 !== hit.sourceSha256 || !authorized()) throw new ModelError('SOURCE_STALE');
  const loc = hit.sourceLocators[0];
  if (!loc || loc.sourceVersion !== source.sha256) throw new ModelError('EVIDENCE_INVALID');
  verifyLegacyLocator(hit, loc, source.bytes);
  const leaf = host.app().workspace.getLeaf('tab');
  if (!authorized()) throw new ModelError('SOURCE_STALE');
  await leaf.openFile(file, { active: true });
  await host.retrieval.verifyHit(hit, path, authorized);
  selectLegacyMarkdown(loc, hit, file, leaf, source.bytes, authorized, host);
  // PDF/DOCX: preserve the true native locator in the result; Obsidian's
  // public file-open API cannot guarantee page/cell navigation for DOCX.
}

type LegacyLocator = AdvancedEvidenceHit['sourceLocators'][number];
function verifyLegacyLocator(
  hit: AdvancedEvidenceHit,
  loc: LegacyLocator,
  bytes: Uint8Array,
): void {
  if (loc.locatorKind === 'markdown') {
    if (
      loc.byteStart === null ||
      loc.byteEnd === null ||
      loc.lineStart === null ||
      loc.lineEnd !== loc.lineStart
    )
      throw new ModelError('EVIDENCE_INVALID');
    const excerpt = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(loc.byteStart, loc.byteEnd),
    );
    if (excerpt !== hit.originalExcerpt) throw new ModelError('EVIDENCE_INVALID');
  } else if (loc.locatorKind !== 'native' || !loc.nativeItemRef)
    throw new ModelError('EVIDENCE_INVALID');
}
function selectLegacyMarkdown(
  loc: LegacyLocator,
  hit: AdvancedEvidenceHit,
  file: TFile,
  leaf: WorkspaceLeaf,
  bytes: Uint8Array,
  authorized: () => boolean,
  host: LegacyAdvancedPort,
): void {
  if (loc.locatorKind === 'markdown') {
    const view = leaf.view;
    if (!host.isMarkdownView(view) || view.file !== file)
      throw new ModelError('NAVIGATION_REJECTED');
    const sourceText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (view.editor.getValue().replace(/\r\n|\r/g, '\n') !== sourceText.replace(/\r\n|\r/g, '\n'))
      throw new ModelError('SOURCE_STALE');
    const prefix = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(0, loc.byteStart!),
    );
    const line = loc.lineStart! - 1,
      ch = prefix.split(/\r\n|\r|\n/).at(-1)!.length;
    if (!authorized()) throw new ModelError('SOURCE_STALE');
    view.editor.setSelection({ line, ch }, { line, ch: ch + hit.originalExcerpt.length });
    if (!authorized()) throw new ModelError('SOURCE_STALE');
    view.editor.scrollIntoView(
      { from: { line, ch }, to: { line, ch: ch + hit.originalExcerpt.length } },
      true,
    );
  }
}
