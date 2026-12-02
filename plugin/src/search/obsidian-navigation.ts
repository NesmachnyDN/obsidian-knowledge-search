import { FileView, MarkdownView, TFile, type App } from 'obsidian';
import { StandaloneError, type EvidenceHit } from '../standalone/contracts';
import type { SourceProvider } from '../standalone/source';
import { SourceNavigator } from './navigation';
import type { AttachmentLinkResolver } from '../standalone/attachment-cards';
export function obsidianNavigator(
  app: App,
  reader: SourceProvider,
  sharedFence: () => boolean,
  basicFence: () => boolean = sharedFence,
  verifyAttachment?: (hit: EvidenceHit) => Promise<void>,
): SourceNavigator<TFile> {
  return new SourceNavigator(
    reader,
    {
      exact: (path) => {
        if (reader.hardSearchScope && !reader.hardSearchScope.allows(path)) return null;
        const file = app.vault.getAbstractFileByPath(path);
        return file instanceof TFile &&
          file.path === path &&
          (!reader.hardSearchScope || reader.hardSearchScope.allows(path))
          ? file
          : null;
      },
      // Never invoke an external executable. Obsidian may not implement an
      // internal viewer for DOCX; in that case report navigation unavailable.
      openAttachment: async (file, guard) => {
        guard();
        const leaf = app.workspace.getLeaf('tab');
        guard();
        await leaf.openFile(file, { active: true });
        guard();
        if (!(leaf.view instanceof FileView) || leaf.view.file !== file)
          throw new StandaloneError('NAVIGATION_REJECTED');
      },
      open: async (file, guard) => {
        guard();
        const leaf = app.workspace.getLeaf('tab');
        guard();
        await leaf.openFile(file, { active: true, state: { mode: 'source', source: true } });
        guard();
        const view = leaf.view;
        if (!(view instanceof MarkdownView) || view.file !== file || view.file.path !== file.path)
          throw new StandaloneError('NAVIGATION_REJECTED');
        return {
          text: () => view.editor.getValue(),
          select: (from, to, guard) => {
            guard();
            if (leaf.view !== view || view.file !== file)
              throw new StandaloneError('NAVIGATION_REJECTED');
            view.editor.setSelection(from, to);
            guard();
            view.editor.scrollIntoView({ from, to }, true);
            guard();
            view.editor.focus();
            guard();
            // Live Preview can hide a Property line and discard selection.
            // Do not report success unless the exact verified span is selected.
            if (view.editor.getSelection() !== view.editor.getRange(from, to))
              throw new StandaloneError('NAVIGATION_REJECTED');
          },
        };
      },
    },
    sharedFence,
    basicFence,
    verifyAttachment,
  );
}

/** Native metadata confirms a canonical, verified source-authored link. The
 * resolver never grants scope; the reader/engine must independently do so. */
export function obsidianAttachmentLinks(
  app: App,
  allowed: (path: string) => boolean,
): AttachmentLinkResolver {
  return (cardPath, target, line, original) => {
    if (!allowed(cardPath)) return null;
    const card = app.vault.getAbstractFileByPath(cardPath);
    if (!(card instanceof TFile) || card.path !== cardPath) return null;
    const cache = app.metadataCache.getFileCache(card);
    const entries = [...(cache?.links ?? []), ...(cache?.embeds ?? [])];
    if (entries.length > 4096) return null;
    const found = entries.some(
      (link) =>
        link.link === target &&
        link.position.start.line === line - 1 &&
        link.position.end.line === line - 1 &&
        (link.original === original.trim() || '!' + link.original === original.trim()),
    );
    if (!found) return null;
    const file = app.metadataCache.getFirstLinkpathDest(target, cardPath);
    if (
      !(file instanceof TFile) ||
      !allowed(file.path) ||
      !allowed(cardPath) ||
      app.vault.getAbstractFileByPath(file.path) !== file
    )
      return null;
    return file.path;
  };
}
