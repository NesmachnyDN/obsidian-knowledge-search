import { Setting } from 'obsidian';
import type { ExtractionConfig } from '../advanced/extraction-protocol';
import type { IngestionStatus } from '../advanced/manager';
import { validAttachmentSettings, type IngestionConfig } from './settings';
import { ingestionDraft, needsOcr, needsStructure, type DraftResult } from './settings-draft';
import { t, f, st, heading, settingsAlert, draftTextRow, draftPathRows } from './settings-layout';
import type { SettingsEditorState } from './settings-setup-actions';

import { openRuntimeEditor, renderDraftToggle } from './settings-runtime-editor';

type DocumentSettingsState = SettingsEditorState & {
  ingestionStatus?: () => IngestionStatus | undefined;
  ingestActive?: () => Promise<void>;
};

export function renderDocumentSettings(root: HTMLElement, state: DocumentSettingsState): void {
  const section = heading(root, 'Documents');
  new Setting(section)
    .setName(t('Local document processing (optional)'))
    .setDesc(
      t(
        'Markdown search never depends on Python, OCR or structured extraction. PDF/DOCX/OCR readiness is not claimed by turning on a preference.',
      ),
    );
  renderNativeDocumentEditor(section, state);
  const ingest = state.ingestionStatus?.();
  new Setting(section).setName(t('Last processing state')).setDesc(
    f('{status}; format: {format}; error: {error}. Not proof of search readiness.', {
      status: st(ingest?.status ?? 'disabled'),
      format: ingest?.lastFormat ?? t('none'),
      error: ingest?.error ?? t('none'),
    }),
  );
  renderIngestionEditor(section, state);
  renderManualIngestion(section, state);
}

function renderNativeDocumentEditor(section: HTMLElement, state: DocumentSettingsState): void {
  new Setting(section)
    .setName(t('Native document text search'))
    .setDesc(
      t(
        'Optional local PDF/DOCX text in the same lexical search. Scan OCR unavailable; AI and legacy ingestion are not admitted together with this mode.',
      ),
    );
  const {
    draft: attachment,
    form: native,
    touch,
    addActions,
  } = openRuntimeEditor(
    section,
    state,
    'attachments',
    () => state.current().attachments ?? { enabled: false, interpreter: '', entry: '' },
  );
  const nativeError = settingsAlert(native);
  new Setting(native).setName(t('Enable native document search after Save')).addToggle((toggle) =>
    toggle.setValue(attachment.enabled).onChange((value) => {
      attachment.enabled = value;
      touch();
    }),
  );
  draftPathRows(
    native,
    attachment,
    ['Trusted local Python interpreter', 'Extraction script (document_extraction.py)'],
    touch,
  );
  addActions(
    nativeError,
    (): DraftResult<ExtractionConfig> => {
      if (
        !validAttachmentSettings(attachment) ||
        (attachment.enabled && state.current().ingestion.enabled)
      )
        return {
          ok: false,
          field: 'attachments',
          message: 'Use an existing trusted local runtime and disable legacy ingestion first.',
        };
      return { ok: true, value: attachment };
    },
    (settings, value) => {
      settings.attachments = { ...value };
    },
  );
}

function renderIngestionEditor(section: HTMLElement, state: DocumentSettingsState): void {
  const {
    draft,
    form: editor,
    touch,
    addActions,
  } = openRuntimeEditor(section, state, 'ingestion', () => state.current().ingestion);
  const fields: Partial<Record<keyof IngestionConfig, HTMLElement>> = {};
  renderDraftToggle(
    editor,
    'Enable local document ingestion after Save',
    draft,
    'enabled',
    touch,
    syncFields,
  );
  const mode = new Setting(editor)
    .setName(t('PDF processing mode'))
    .setDesc(t('Explicit mode; no hidden OCR or structural fallback.'))
    .addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute('aria-label', t('PDF processing mode'));
      return dropdown
        .addOption('text', t('Native text PDF'))
        .addOption('ocr', t('OCR (RU/EN Tesseract)'))
        .addOption('structured', t('Structured layout and tables'))
        .addOption('structured-ocr', t('Structured + OCR'))
        .setValue(draft.pdfMode)
        .onChange((value) => {
          draft.pdfMode = value as IngestionConfig['pdfMode'];
          touch();
          syncFields();
        });
    });
  fields.pdfMode = mode.settingEl;
  for (const [key, title] of [
    ['interpreter', 'Trusted local Python interpreter'],
    ['entry', 'Ingestion script (advanced_ingest.py)'],
    ['tokenizerSnapshot', 'Pinned tokenizer snapshot'],
    ['tessdataPath', 'Local OCR language assets'],
    ['artifactsPath', 'Pinned structured extraction artifacts'],
  ] as const) {
    fields[key] = draftTextRow(editor, title, draft[key], (value) => {
      draft[key] = value;
      touch();
    });
  }
  function syncFields(): void {
    for (const [key, row] of Object.entries(fields) as [keyof IngestionConfig, HTMLElement][]) {
      row.hidden =
        !draft.enabled ||
        (key === 'tessdataPath' && !needsOcr(draft.pdfMode)) ||
        (key === 'artifactsPath' && !needsStructure(draft.pdfMode));
    }
  }
  syncFields();
  const error = settingsAlert(editor);
  addActions(error, () => ingestionDraft(draft));
}

function renderManualIngestion(section: HTMLElement, state: DocumentSettingsState): void {
  if (state.ingestActive) {
    const result = settingsAlert(section);
    new Setting(section)
      .setName(t('Process active source'))
      .setDesc(t('Manual operation on the selected source only; no bulk indexing.'))
      .addButton((button) =>
        button
          .setButtonText(t('Ingest active document'))
          .setDisabled(!state.current().ingestion.enabled)
          .onClick(async () => {
            try {
              await state.ingestActive?.();
              state.redraw();
            } catch {
              result.textContent = t('Ingestion refused or failed. Check diagnostics.');
            }
          }),
      );
  }
}
