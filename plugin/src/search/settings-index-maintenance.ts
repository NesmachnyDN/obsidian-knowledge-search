import { Notice, Setting, type App } from 'obsidian';
import { settingsAlert, settingsDetails, t, f } from './settings-layout';
import { renderIndexStatus, renderLegacyIndexStatus } from './settings-status-sections';
import { SettingsConfirmationModal } from './settings-confirmation-modal';

type MaintenanceState = Parameters<typeof renderIndexStatus>[1] & {
  app: App;
  openEditors: Set<string>;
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
          'Index or rebuild only the open document for the separate BGE-M3 search. These actions do not rebuild the API dense index.',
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
      .setDesc(t('Open the separate local BGE-M3 search for processed documents.'))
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
  renderPurge(section, state);
  const extra = settingsDetails(
    section,
    state.openEditors,
    'extra-index',
    'Separate document index (legacy mode)',
    'Use these actions only for the older local BGE-M3 index. They do not update normal search or the configurable API index.',
  );
  renderLegacyIndexStatus(extra, state);
  renderLegacyOperations(extra, state);
  renderLegacySearch(extra, state);
  new Setting(section)
    .setName(t('Refresh status'))
    .setDesc(
      t(
        'Update the displayed index and connection statuses without starting indexing or network requests.',
      ),
    )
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
        'Use to free index space or recover from a damaged index. Turn off local search first. Only index files are removed; your notes and attachments remain.',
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
              'Delete the local index files? Notes and attachments remain unchanged. Enabling local search again will require indexing. Keep local search disabled until cleanup finishes.',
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
