import type { MarkdownView } from 'obsidian';
import { StandaloneError } from '../standalone/contracts';
import type { BoundedVaultReader } from '../standalone/source';
import { editorChatScope } from './chat-native-scope';
import type { HostPresentation } from './host-presentation';
import type { ScopeSelector } from '../standalone/chat-scope';

type ChatOpenPort<View, File extends { path: string }> = Readonly<{
  presentation: Pick<HostPresentation, 'beginChat' | 'current' | 'openChat'>;
  sourceRevision(): number;
  sourceCurrent(revision: number): boolean;
  unloaded(): boolean;
  settingsChanging(): boolean;
  reader(): Pick<BoundedVaultReader, 'read'> | undefined;
  activeView(): Pick<MarkdownView, 'editor' | 'file'> | null;
  isFile(value: unknown): value is File;
  fileAt(path: string): unknown;
  pathAllowed(path: string): boolean;
  chatType: string;
  isChatView(value: unknown): value is View;
  applyScope(view: View, scope: ScopeSelector): void;
}>;
export async function openPinnedHostChat<View, File extends { path: string }>(
  kind: 'active-note' | 'editor-selection' | undefined,
  host: ChatOpenPort<View, File>,
): Promise<void> {
  const presentation = host.presentation;
  const fence = presentation.beginChat();
  const revision = host.sourceRevision();
  const current = () =>
    !host.unloaded() &&
    !host.settingsChanging() &&
    presentation.current(fence) &&
    host.sourceCurrent(revision);
  if (!current()) throw new StandaloneError('SOURCE_CHANGED');
  let captured: ReturnType<typeof editorChatScope> | undefined;
  let pinned = () => current();
  if (kind) {
    const reader = host.reader(),
      view = host.activeView(),
      file = view?.file;
    if (!reader || !view || !host.isFile(file)) throw new StandaloneError('SOURCE_REJECTED');
    const path = file.path,
      editor = view.editor;
    if (!current() || !host.pathAllowed(path)) throw new StandaloneError('SOURCE_REJECTED');
    const editorText = editor.getValue();
    const selections = () =>
      editor.listSelections().map((item) => ({
        anchor: { line: item.anchor.line, utf16Column: item.anchor.ch },
        head: { line: item.head.line, utf16Column: item.head.ch },
      }));
    const selected = selections(),
      selectionKey = JSON.stringify(selected);
    if (kind === 'editor-selection' && selected.length !== 1)
      throw new StandaloneError('SCOPE_INVALID');
    pinned = () =>
      current() &&
      host.reader() === reader &&
      view.file === file &&
      file.path === path &&
      host.fileAt(path) === file &&
      view.editor === editor &&
      host.pathAllowed(path) &&
      editor.getValue() === editorText &&
      (kind !== 'editor-selection' || JSON.stringify(selections()) === selectionKey);
    const active = () => pinned() && host.activeView() === view;
    if (!active()) throw new StandaloneError('SOURCE_CHANGED');
    const bytes = await reader.read(path);
    if (!active()) throw new StandaloneError('SOURCE_CHANGED');
    captured = editorChatScope(kind, path, editorText, bytes, selected[0]);
  }
  const opened = await presentation.openChat(
    host.chatType,
    { pinned, current },
    captured,
    host.isChatView,
    host.applyScope,
  );
  if (!opened) throw new StandaloneError('SOURCE_CHANGED');
}
