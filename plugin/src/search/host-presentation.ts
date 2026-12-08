import type { Plugin, View, Workspace, WorkspaceLeaf } from 'obsidian';

type PresentationWorkspace = Pick<Workspace, 'getLeavesOfType' | 'getLeaf' | 'revealLeaf'>;

type PresentationHost = Pick<Plugin, 'registerView' | 'addCommand' | 'addRibbonIcon'>;

export type ChatOpenFence = { readonly epoch: number };

type ViewRegistration = {
  readonly type: string;
  readonly factory: (leaf: WorkspaceLeaf) => View;
};

/** Owns host-view registration and fenced presentation, never source or policy admission. */
export class HostPresentation {
  private chatOpenEpoch = 0;
  private closed = false;

  constructor(
    private readonly host: PresentationHost,
    private readonly workspace: () => PresentationWorkspace,
  ) {}

  registerViews(
    search: ViewRegistration,
    chat: ViewRegistration,
    openSearch: () => Promise<void>,
    searchLabel: string,
  ): void {
    this.host.registerView(search.type, search.factory);
    const open = () => {
      void openSearch();
    };
    this.host.addRibbonIcon('file-search', searchLabel, open);
    this.host.addCommand({
      id: 'open-standalone-search',
      name: 'Open Standalone search',
      callback: open,
    });
    this.host.registerView(chat.type, chat.factory);
  }

  close(): void {
    this.closed = true;
    this.chatOpenEpoch++;
  }

  async openSearch(type: string): Promise<void> {
    if (this.closed) return;
    const workspace = this.workspace();
    const leaf = workspace.getLeavesOfType(type)[0] ?? workspace.getLeaf('tab');
    await leaf.setViewState({ type, active: true });
    if (!this.closed) await this.workspace().revealLeaf(leaf);
  }

  beginChat(): ChatOpenFence {
    return { epoch: ++this.chatOpenEpoch };
  }

  current(fence: ChatOpenFence): boolean {
    return !this.closed && fence.epoch === this.chatOpenEpoch;
  }

  async openChat<View, Scope>(
    type: string,
    guards: { readonly pinned: () => boolean; readonly current: () => boolean },
    scope: Scope | undefined,
    isChatView: (view: unknown) => view is View,
    applyScope: (view: View, scope: Scope) => void,
  ): Promise<boolean> {
    const workspace = this.workspace();
    const leaf = workspace.getLeavesOfType(type)[0] ?? workspace.getLeaf('tab');
    if (!guards.pinned()) return false;
    if (!isChatView(leaf.view)) await leaf.setViewState({ type, active: true });
    if (!guards.pinned() || !isChatView(leaf.view)) return false;
    if (scope !== undefined) applyScope(leaf.view, scope);
    if (guards.current()) await this.workspace().revealLeaf(leaf);
    return true;
  }
}
