import { Modal, type App } from 'obsidian';
import { renderProviderSettings, type AiDrafts } from '../ai/settings-ui';
import { StandaloneError } from '../standalone/contracts';
import type { SearchSettings } from './settings';
import type { ProviderPreference } from '../ai/contracts';
import { applySettingsLayout } from './settings-layout';

/** Generation preferences presentation only. The composition owner admits and persists changes. */
export class ChatSettingsModal extends Modal {
  private active = false;
  private release?: () => void;
  private readonly drafts: AiDrafts = {};
  private readonly openEditors = new Set<string>(['ai-generation']);
  constructor(
    app: App,
    private readonly current: () => SearchSettings,
    private readonly unloaded: () => boolean,
    private readonly save: (pref: ProviderPreference) => Promise<void>,
  ) {
    super(app);
  }
  onOpen(): void {
    this.active = true;
    this.render();
  }
  private render(): void {
    if (!this.active || this.unloaded()) return;
    this.release?.();
    this.contentEl.replaceChildren();
    applySettingsLayout(this.contentEl);
    this.release = renderProviderSettings(
      this.contentEl,
      this.app,
      this.current().ai,
      this.drafts,
      this.openEditors,
      this.current().presentationMode === 'expert',
      async (role, pref) => {
        if (!this.active || this.unloaded() || role !== 'generation')
          throw new StandaloneError('CANCELLED');
        await this.save(pref);
      },
      () => this.render(),
      undefined,
      ['generation'],
    );
  }
  onClose(): void {
    this.active = false;
    this.release?.();
    this.release = undefined;
    this.contentEl.replaceChildren();
  }
}
