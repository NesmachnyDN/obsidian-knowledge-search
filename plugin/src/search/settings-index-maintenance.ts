import { Notice, Setting, type App } from 'obsidian';
import { settingsAlert, t, f } from './settings-layout';
import { renderIndexStatus } from './settings-status-sections';
import { SettingsConfirmationModal } from './settings-confirmation-modal';

type MaintenanceState = Parameters<typeof renderIndexStatus>[1] & {
  app: App;
  purge: () => Promise<number>;
  indexActive?: () => Promise<void>;
  rebuildActive?: () => Promise<void>;
  cancelAdvanced?: () => Promise<void>;
  openAdvanced?: () => void;
  redraw: () => void;
  refreshReadOnly: () => void;
};

function renderLegacyOperations(section: HTMLElement, state: MaintenanceState): void {
  if (state.indexActive && state.rebuildActive && state.cancelAdvanced) {
    const error = settingsAlert(section);
    const action = async (task: () => Promise<void>): Promise<void> => {
      try {
        await task();
        state.redraw();
      } catch {
        error.textContent = t('Index operation failed or was refused. Check diagnostics.');
      }
    };
    new Setting(section)
      .setName(t('Legacy document index operations'))
      .setDesc(
        t(
          'Local BGE-M3, active document only. These actions do not rebuild the API dense index. Verified previous generations remain protected by storage contracts.',
        ),
      )
      .addButton((button) =>
        button
          .setButtonText(t('Index legacy source'))
          .setDisabled(!state.current().ingestion.enabled)
          .onClick(() => action(state.indexActive!)),
      )
      .addButton((button) =>
        button
          .setButtonText(t('Rebuild legacy source'))
          .setDisabled(!state.current().ingestion.enabled)
          .onClick(() => action(state.rebuildActive!)),
      )
      .addButton((button) =>
        button
          .setButtonText(t('Cancel legacy operation'))
          .onClick(() => action(state.cancelAdvanced!)),
      );
  }
}

function renderLegacySearch(section: HTMLElement, state: MaintenanceState): void {
  if (state.openAdvanced)
    new Setting(section)
      .setName(t('Legacy document search'))
      .setDesc(
        t(
          'Local BGE-M3 document search, separate from the API dense / hybrid search in Standalone.',
        ),
      )
      .addButton((button) =>
        button
          .setButtonText(t('Open legacy search'))
          .setDisabled(!state.current().ingestion.enabled)
          .onClick(() => state.openAdvanced?.()),
      );
}

/** Presentation only: the composition owner still admits every operation and purge. */
export function renderIndexMaintenance(root: HTMLElement, state: MaintenanceState): void {
  const section = renderIndexStatus(root, state);
  renderLegacyOperations(section, state);
  renderLegacySearch(section, state);
  renderPurge(section, state);
  new Setting(section)
    .setName(t('Refresh status'))
    .setDesc(t('Manually reread existing state; does not trigger indexing or network access.'))
    .addButton((button) => {
      button.buttonEl.dataset.oksFocus = 'refresh';
      return button.setButtonText(t('Refresh')).onClick(() => state.refreshReadOnly());
    });
}

function renderPurge(section: HTMLElement, state: MaintenanceState): void {
  const purge = state.purge;
  new Setting(section)
    .setName(t('Delete derived offline index'))
    .setDesc(
      t(
        'Only when offline indexing is disabled. Removes recognized host-private index files, never notes.',
      ),
    )
    .addButton((button) =>
      button
        .setButtonText(t('Clear derived files'))
        .setWarning()
        .setDisabled(state.current().enabled)
        .onClick(() => {
          new SettingsConfirmationModal(state.app, {
            title: 'Confirm derived-index cleanup',
            description:
              'Only recognized host-private index files will be deleted. Original Vault notes will not be touched. Indexing must remain disabled.',
            label: 'Delete derived files',
            warning: true,
            confirm: async (close) => {
              try {
                const count = await purge();
                new Notice(f('OKS: cleared {count} derived files.', { count }));
              } catch {
                new Notice(t('OKS: cleanup refused or failed.'));
              }
              close();
            },
          }).open();
        }),
    );
}
