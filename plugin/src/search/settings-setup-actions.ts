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

/** Persist through the tab; only the still-current render may close its draft. */
export async function commitCurrentDraft(
  commit: (change: (settings: SearchSettings) => void, error: HTMLElement) => Promise<boolean>,
  change: (settings: SearchSettings) => void,
  error: HTMLElement,
  current: () => boolean,
  close: () => void,
): Promise<void> {
  if ((await commit(change, error)) && current()) close();
}

type PreviewPorts<C, D> = {
  message: (source: string) => string;
  parse: () => C | null;
  preview?: (config: C) => Promise<D>;
  invalid: string;
  error: Pick<HTMLElement, 'textContent'>;
  result: Pick<HTMLElement, 'textContent'>;
  begin: () => number;
  current: (revision: number) => boolean;
  format: (decision: D) => string;
};

/** A local dry-run preview publishes only for the render and revision that started it. */
export async function runLocalPreview<C, D>(ports: PreviewPorts<C, D>): Promise<void> {
  const config = ports.parse();
  if (!config || !ports.preview) {
    ports.error.textContent = ports.message(ports.invalid);
    return;
  }
  const revision = ports.begin();
  ports.error.textContent = '';
  ports.result.textContent = ports.message('Checking local original…');
  try {
    const decision = await ports.preview(config);
    if (ports.current(revision)) ports.result.textContent = ports.format(decision);
  } catch {
    if (ports.current(revision))
      ports.result.textContent = ports.message('Local preview unavailable.');
  }
}
