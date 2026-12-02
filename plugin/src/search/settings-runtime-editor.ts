import { Setting } from 'obsidian';
import { settingsDisclosure, t } from './settings-layout';
import type { DraftResult } from './settings-draft';
import type { SearchSettings } from './settings';
import type { RuntimeDraftKey, SettingsEditorState } from './settings-setup-actions';

const editorLabels: Record<
  RuntimeDraftKey,
  { key: string; title: string; open: string; save: string }
> = {
  attachments: {
    key: 'native-documents',
    title: 'Native document runtime',
    open: 'Configure native document search',
    save: 'Native document setup draft',
  },
  ingestion: {
    key: 'documents',
    title: 'Processing setup',
    open: 'Configure documents',
    save: 'Document setup draft',
  },
  advanced: {
    key: 'backend',
    title: 'Backend setup',
    open: 'Configure local backend',
    save: 'Backend draft',
  },
  probe: { key: 'probe', title: 'Probe setup', open: 'Configure probe', save: 'Probe draft' },
};

/** Bind a tab-owned unsaved draft to its editor; validation and persistence stay with the caller. */
export function openRuntimeEditor<K extends RuntimeDraftKey>(
  section: HTMLElement,
  state: SettingsEditorState,
  field: K,
  initial: () => NonNullable<SearchSettings[K]>,
) {
  const labels = editorLabels[field];
  const draft = state.drafts[field] ?? structuredClone(initial());
  const touch = () => {
    state.drafts[field] = draft;
  };
  const { form } = settingsDisclosure(
    section,
    state.openEditors,
    labels.key,
    labels.title,
    labels.open,
    touch,
  );
  const addActions = (
    error: HTMLElement,
    validate: () => DraftResult<NonNullable<SearchSettings[K]>>,
    apply: (settings: SearchSettings, value: NonNullable<SearchSettings[K]>) => void = (
      settings,
      value,
    ) => {
      settings[field] = value;
    },
  ) =>
    state.setupDraftActions(form, labels.save, labels.key, error, validate, apply, () => {
      state.drafts[field] = undefined;
    });
  return { draft, form, touch, addActions };
}

export function renderDraftToggle<K extends 'enabled' | 'fixtureMode'>(
  form: HTMLElement,
  label: string,
  draft: Record<K, boolean>,
  key: K,
  touch: () => void,
  changed: (value: boolean) => void,
): void {
  new Setting(form).setName(t(label)).addToggle((toggle) => {
    toggle.toggleEl.setAttribute('aria-label', t(label));
    return toggle.setValue(draft[key]).onChange((value) => {
      draft[key] = value;
      touch();
      changed(value);
    });
  });
}
