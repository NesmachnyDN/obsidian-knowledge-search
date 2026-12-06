import { Setting } from 'obsidian';
import type { ExtractionConfig } from '../advanced/extraction-protocol';
import type { IngestionStatus } from '../advanced/manager';
import { validAttachmentSettings, type IngestionConfig } from './settings';
import { ingestionDraft, needsOcr, needsStructure, type DraftResult } from './settings-draft';
import {
  t,
  f,
  st,
  heading,
  settingsAlert,
  draftTextRow,
  draftPathRows,
  settingsDetails,
  setRowsVisible,
} from './settings-layout';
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
        'For notes only, no setup is needed. To search inside attachments, configure the local document runtime below. It must already be installed on this computer.',
      ),
    );
  renderNativeDocumentEditor(section, state);
  const extra = settingsDetails(
    section,
    state.openEditors,
    'extra-documents',
    'Additional document tools (legacy mode)',
    'Separate tools for the open document, including OCR. The older semantic search uses BGE-M3; it is not required for normal search. Turn off document search before enabling this mode.',
  );
  const ingest = state.ingestionStatus?.();
  new Setting(extra).setName(t('Last processing state')).setDesc(
    f('{status}; last document format: {format}; error: {error}.', {
      status: st(ingest?.status ?? 'disabled'),
      format: ingest?.lastFormat ?? t('none'),
      error: ingest?.error ?? t('none'),
    }),
  );
  renderIngestionEditor(extra, state);
  renderManualIngestion(extra, state);
}

function renderNativeDocumentEditor(section: HTMLElement, state: DocumentSettingsState): void {
  new Setting(section)
    .setName(
      t('Native document text search') +
        ' · ' +
        t(state.current().attachments?.enabled ? 'enabled' : 'disabled'),
    )
    .setDesc(
      t(
        'Search text in PDF, DOCX, XLSX, PPTX, ArchiMate, CSV and TXT alongside notes. Scans and text in images are not recognized. This mode cannot run together with AI search or separate document processing.',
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
  native.createEl('p', {
    text: t(
      'Enable document search, enter both paths to the installed runtime, and save. Indexing starts automatically when local search is enabled and not paused.',
    ),
  });
  const nativeError = settingsAlert(native);
  const fields: HTMLElement[] = [];
  renderDraftToggle(
    native,
    'Enable native document search after Save',
    attachment,
    'enabled',
    touch,
    () => setRowsVisible(fields, attachment.enabled),
  );
  fields.push(
    ...draftPathRows(
      native,
      attachment,
      ['Trusted local Python interpreter', 'Extraction script (document_extraction.py)'],
      touch,
      [
        'Full path to the Python executable in the installed document runtime, for example /opt/oks/venv/bin/python.',
        'Full path to document_extraction.py from the installed OKS runtime, for example /opt/oks/engine/document_extraction.py.',
      ],
    ),
  );
  setRowsVisible(fields, attachment.enabled);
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
          message:
            'Enter full paths to the installed Python executable and document_extraction.py. Turn off separate document processing before enabling document search.',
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
    .setDesc(
      t(
        'Choose text for ordinary PDFs, OCR for scanned pages, structured layout for tables, or both. Install the required local components first.',
      ),
    )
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
  for (const [key, title, help] of [
    [
      'interpreter',
      'Trusted local Python interpreter',
      'Full path to the Python executable for this processing runtime.',
    ],
    [
      'entry',
      'Ingestion script (advanced_ingest.py)',
      'Full path to advanced_ingest.py in the installed processing runtime.',
    ],
    [
      'tokenizerSnapshot',
      'Pinned tokenizer snapshot',
      'Directory containing the installed tokenizer files for this runtime.',
    ],
    [
      'tessdataPath',
      'Local OCR language assets',
      'Directory containing Tesseract language data for Russian and English.',
    ],
    [
      'artifactsPath',
      'Pinned structured extraction artifacts',
      'Directory containing the installed layout and table extraction files.',
    ],
  ] as const) {
    fields[key] = draftTextRow(
      editor,
      title,
      draft[key],
      (value) => {
        draft[key] = value;
        touch();
      },
      help,
    );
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
      .setDesc(
        t(
          'Extract content from the currently open document using the selected processing mode. Other files are not processed.',
        ),
      )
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
