import type { DraftResult } from './settings-draft';
import type { SearchSettings } from './settings';

/** Keep invalid and failed drafts open; close only on explicit cancel or successful commit. */
export function validatedSetupActions<T>(ports: {
  validate: () => DraftResult<T>;
  commit: (value: T) => Promise<boolean>;
  invalid: (message: string) => void;
  close: () => void;
}): { save: () => Promise<void>; cancel: () => void } {
  return {
    save: async () => {
      const result = ports.validate();
      if (!result.ok) {
        ports.invalid(result.message);
        return;
      }
      if (await ports.commit(result.value)) ports.close();
    },
    cancel: ports.close,
  };
}

/** The tab owns drafts and commits; section renderers never persist independently. */
export type RuntimeDraftKey = 'attachments' | 'ingestion' | 'advanced' | 'probe';
export type RuntimeSettingsDrafts = { [K in RuntimeDraftKey]?: NonNullable<SearchSettings[K]> };

export type SettingsEditorState = {
  current: () => SearchSettings;
  drafts: RuntimeSettingsDrafts;
  openEditors: Set<string>;
  setupDraftActions: <T>(
    form: HTMLElement,
    name: string,
    key: string,
    error: HTMLElement,
    validate: () => DraftResult<T>,
    apply: (settings: SearchSettings, value: T) => void,
    discard: () => void,
  ) => void;
  redraw: () => void;
};
