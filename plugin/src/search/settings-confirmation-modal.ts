import { Modal, Setting, type App } from 'obsidian';
import { applySettingsLayout, t } from './settings-layout';

type Confirmation = {
  title: string;
  description: string;
  label: string;
  warning?: boolean;
  confirm: (close: () => void) => Promise<void>;
};

/** Shared presentation only. The caller retains action authority and close timing. */
export class SettingsConfirmationModal extends Modal {
  constructor(
    app: App,
    private readonly options: Confirmation,
  ) {
    super(app);
  }

  onOpen(): void {
    const { title, description, label, warning, confirm } = this.options;
    applySettingsLayout(this.contentEl);
    this.contentEl.createEl('h3', { text: t(title) });
    this.contentEl.createEl('p', { text: t(description) });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText(t('Cancel')).onClick(() => this.close()))
      .addButton((b) => {
        b.setButtonText(t(label));
        if (warning) b.setWarning();
        return b.onClick(() => confirm(() => this.close()));
      });
  }
}
