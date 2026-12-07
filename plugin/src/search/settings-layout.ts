import { Setting, getLanguage } from 'obsidian';
import {
  translateSettings,
  formatSettings,
  localizeSettingsState,
  type SettingsDisplayState,
} from './settings-i18n';

export const t = (source: string): string => translateSettings(source, getLanguage());
export const f = (source: string, values: Record<string, string | number>): string =>
  formatSettings(source, values, getLanguage());
export const st = (state?: SettingsDisplayState): string =>
  localizeSettingsState(state, getLanguage());

export const heading = (root: HTMLElement, name: string): HTMLElement => {
  const section = root.createEl('section');
  section.setAttribute('aria-label', t(name));
  section.createEl('h3', { text: t(name) });
  return section;
};

export const settingsAlert = (root: HTMLElement): HTMLElement => {
  const error = root.createEl('p');
  error.setAttribute('role', 'alert');
  error.setAttribute('aria-live', 'polite');
  return error;
};

// Scope all overrides to OKS. Settings can live in a separate Electron document.
const layout = `
.oks-settings-layout [hidden] { display: none !important; }
.oks-settings-layout.oks-settings-surface { padding-inline: clamp(8px, 2vw, 32px) !important; }
.oks-settings-layout .setting-item {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-inline: clamp(8px, 2vw, 16px);
  min-width: 0;
}
.oks-settings-layout .setting-item-info {
  flex: 1 1 12rem;
  min-width: 0;
  max-width: 100%;
  margin: 0;
  overflow-wrap: anywhere;
}
.oks-settings-layout .setting-item-name,
.oks-settings-layout .setting-item-description {
  white-space: normal;
  overflow-wrap: anywhere;
  text-overflow: clip;
}
.oks-settings-layout .setting-item-control {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
  gap: 8px;
}
.oks-settings-layout .setting-item-control > * {
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
/* Keep multiline editors below their help text instead of in the compact control column. */
.oks-settings-layout .setting-item:has(> .setting-item-control > textarea) {
  flex-direction: column;
  flex-wrap: nowrap;
  align-items: stretch;
}
.oks-settings-layout .setting-item:has(> .setting-item-control > textarea) > .setting-item-info,
.oks-settings-layout .setting-item-control:has(> textarea) {
  flex: 0 0 auto;
  width: 100%;
  box-sizing: border-box;
}
.oks-settings-layout .setting-item-control > textarea {
  width: 100%;
  min-height: 10rem;
  font-family: var(--font-monospace, monospace);
  white-space: pre;
  overflow: auto;
  resize: vertical;
}
.oks-settings-layout button {
  white-space: normal;
  overflow-wrap: anywhere;
  height: auto;
  min-height: var(--input-height);
  max-width: 100%;
  text-align: center;
}
.oks-settings-layout select,
.oks-settings-layout input { max-width: 100%; min-width: 0; }
/* The host's invisible dropdown measurement clone must not extend scroll geometry. */
.oks-settings-layout .dropdown.is-measuring {
  position: fixed !important;
  left: 0 !important;
  top: 0 !important;
  visibility: hidden !important;
  pointer-events: none;
}
.oks-settings-layout details { margin-block: 0.75em; }
.oks-settings-layout summary { cursor: pointer; font-weight: var(--font-medium); padding: 8px; overflow-wrap: anywhere; }
.oks-settings-layout details > p { padding-inline: 8px; color: var(--text-muted); }
.oks-settings-layout p, .oks-settings-layout h2,
.oks-settings-layout h3 { overflow-wrap: anywhere; }
`;

export function applySettingsLayout(root: HTMLElement, surface = false): void {
  root.classList.add('oks-settings-layout');
  if (surface) root.classList.add('oks-settings-surface');
  root.createEl('style', { text: layout });
}

/** Use only the Settings document; never the global main-window document. */
export function restoreSettingsFocus(root: HTMLElement, key: string): void {
  const target = [...root.querySelectorAll<HTMLElement>('[data-oks-focus]')].find(
    (el) => el.dataset.oksFocus === key,
  );
  target?.focus();
}

export function settingsDisclosure(
  parent: HTMLElement,
  openEditors: Set<string>,
  key: string,
  title: string,
  openLabel: string,
  onOpen: () => void,
  onClose?: () => void,
): { form: HTMLElement; open: () => void } {
  // The opener must precede the form in DOM order. Native Tab enters it next.
  const row = new Setting(parent).setName(t(title));
  const form = parent.createEl('div');
  form.id = 'oks-settings-editor-' + key;
  let opener: HTMLButtonElement;
  const setOpen = (open: boolean): void => {
    if (open) {
      openEditors.add(key);
      onOpen();
    } else {
      openEditors.delete(key);
      onClose?.();
    }
    form.hidden = !open;
    opener.setAttribute('aria-expanded', String(open));
    opener.textContent = t(open ? 'Close editor' : openLabel);
  };
  row.addButton((button) => {
    opener = button.buttonEl;
    opener.dataset.oksFocus = key;
    opener.setAttribute('aria-controls', form.id);
    setOpen(openEditors.has(key));
    button.onClick(() => setOpen(form.hidden === true));
  });
  return {
    form,
    open: () => {
      setOpen(true);
      opener.focus();
    },
  };
}

/** Native keyboard-accessible disclosure; reuse the tab's presentation-only open state. */
export function settingsDetails(
  parent: HTMLElement,
  openEditors: Set<string>,
  key: string,
  title: string,
  help: string,
): HTMLElement {
  const details = parent.createEl('details');
  details.dataset.oksGroup = key;
  details.open = openEditors.has(key);
  details.createEl('summary', { text: t(title) });
  details.createEl('p', { text: t(help) });
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return;
    if (details.open) openEditors.add(key);
    else openEditors.delete(key);
  });
  return details;
}

export function draftTextRow(
  form: HTMLElement,
  label: string,
  value: string,
  change: (value: string) => void,
  help?: string,
): HTMLElement {
  const row = new Setting(form).setName(t(label));
  if (help) row.setDesc(t(help));
  return row.addText((text) => {
    text.inputEl.setAttribute('aria-label', t(label));
    return text.setValue(value).onChange(change);
  }).settingEl;
}

export function setRowsVisible(rows: readonly HTMLElement[], visible: boolean): void {
  for (const row of rows) row.hidden = !visible;
}

/** The trusted interpreter and entry fields share presentation, not validation. */
export function draftPathRows(
  form: HTMLElement,
  draft: { interpreter: string; entry: string },
  labels: readonly [string, string],
  changed: () => void,
  help?: readonly [string, string],
): HTMLElement[] {
  return (['interpreter', 'entry'] as const).map((key, index) =>
    draftTextRow(
      form,
      labels[index]!,
      draft[key],
      (value) => {
        draft[key] = value;
        changed();
      },
      help?.[index],
    ),
  );
}
