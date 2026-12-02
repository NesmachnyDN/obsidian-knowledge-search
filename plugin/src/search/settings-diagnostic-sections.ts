import { Notice, Setting } from 'obsidian';
import type { AdvancedHealth, AdvancedConfig } from '../advanced/health';
import { advancedDraft, probeDraft } from './settings-draft';
import { t, f, st, heading, settingsAlert, draftPathRows, setRowsVisible } from './settings-layout';
import type { SettingsEditorState } from './settings-setup-actions';

import { openRuntimeEditor, renderDraftToggle } from './settings-runtime-editor';

type DiagnosticSettingsState = SettingsEditorState & {
  health: () => AdvancedHealth;
  checkHealth: () => Promise<void>;
};

export function renderDiagnosticSettings(root: HTMLElement, state: DiagnosticSettingsState): void {
  const section = heading(root, 'Advanced diagnostics');
  renderHealthStatus(section, state);
  renderBackendEditor(section, state);
  renderProbeEditor(section, state);
}

function renderHealthStatus(section: HTMLElement, state: DiagnosticSettingsState): void {
  const health = state.health();
  new Setting(section)
    .setName(t('Health-only local backend'))
    .setDesc(
      f(
        'State: {status}; profile: {profile}; error: {error}. Health readiness never implies AI, OCR or document readiness.',
        {
          status: st(health.status),
          profile: st(health.profile),
          error: health.error ?? t('none'),
        },
      ),
    )
    .addButton((button) =>
      button
        .setButtonText(t('Recheck health'))
        .setDisabled(!state.current().advanced.enabled)
        .onClick(async () => {
          try {
            await state.checkHealth();
            state.redraw();
          } catch {
            new Notice(t('OKS: health check failed.'));
          }
        }),
    );
}

function renderBackendEditor(section: HTMLElement, state: DiagnosticSettingsState): void {
  const {
    draft,
    form: editor,
    touch,
    addActions,
  } = openRuntimeEditor(section, state, 'advanced', () => state.current().advanced);
  const fields: HTMLElement[] = [];
  renderDraftToggle(
    editor,
    'Enable trusted local health backend after Save',
    draft,
    'enabled',
    touch,
    () => setRowsVisible(fields, draft.enabled),
  );
  fields.push(
    new Setting(editor).setName(t('Backend profile')).addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute('aria-label', t('Backend profile'));
      return dropdown
        .addOption('none', t('None'))
        .addOption('local-stdio', t('Trusted local stdio'))
        .setValue(draft.profile)
        .onChange((value) => {
          draft.profile = value as AdvancedConfig['profile'];
          touch();
        });
    }).settingEl,
  );
  fields.push(
    ...draftPathRows(
      editor,
      draft,
      ['Trusted absolute Python executable', 'Trusted absolute health entry'],
      touch,
    ),
  );
  setRowsVisible(fields, draft.enabled);
  const error = settingsAlert(editor);
  addActions(error, () => advancedDraft(draft));
}

function renderProbeEditor(section: HTMLElement, state: DiagnosticSettingsState): void {
  const legacy = heading(section, 'Legacy synthetic probe (diagnostic only)');
  new Setting(legacy)
    .setName(t('Synthetic fixtures only'))
    .setDesc(t('Not part of basic search. This tool does not run automatically.'));
  const {
    draft: probe,
    form: probeForm,
    touch,
    addActions,
  } = openRuntimeEditor(legacy, state, 'probe', () => state.current().probe);
  const paths: HTMLElement[] = [];
  renderDraftToggle(
    probeForm,
    'Enable manual synthetic probe',
    probe,
    'fixtureMode',
    touch,
    (value) => setRowsVisible(paths, value),
  );
  paths.push(
    ...draftPathRows(
      probeForm,
      probe,
      ['Trusted Python executable', 'Trusted synthetic probe entry'],
      touch,
    ),
  );
  setRowsVisible(paths, probe.fixtureMode);
  const probeError = settingsAlert(probeForm);
  addActions(probeError, () => probeDraft(probe));
}
