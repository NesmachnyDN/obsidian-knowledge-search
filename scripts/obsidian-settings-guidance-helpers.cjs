// Reused only by the isolated Settings host smoke fixtures.
function openGroup(root, key) {
  root().querySelector('[data-oks-group="' + key + '"]').open = true;
}

function checkNativeSetup({ root, row, press, assert, p, engine, locale }) {
  for (const key of ['extra-documents', 'extra-index', 'processing-policy'])
    assert(
      root().querySelector('[data-oks-group="' + key + '"]').open === false,
      'COLLAPSED_' + key,
    );
  const ru = locale === 'ru';
  const labels = ru
    ? [
        'Локальная среда обработки документов',
        'Настроить поиск по документам',
        'Включить поиск по документам после сохранения',
        'Путь к Python',
        'Путь к скрипту извлечения document_extraction.py',
        'Настройки поиска по документам',
        'Отмена',
      ]
    : [
        'Native document runtime',
        'Configure native document search',
        'Enable native document search after Save',
        'Trusted local Python interpreter',
        'Extraction script (document_extraction.py)',
        'Native document setup draft',
        'Cancel',
      ];
  if (ru) {
    assert(
      root().textContent.includes('PDF, DOCX, XLSX, PPTX, ArchiMate, CSV и TXT'),
      'FORMAT_GUIDANCE',
    );
    assert(
      root().textContent.includes('Сканы и текст на изображениях не распознаются'),
      'OCR_LIMIT',
    );
  }
  press(row(labels[0]), labels[1]);
  const form = root().querySelector('#oks-settings-editor-native-documents');
  assert(row(labels[3], form).hidden, 'NATIVE_PATHS_HIDDEN');
  row(labels[2], form).querySelector('.checkbox-container').click();
  assert(!row(labels[3], form).hidden, 'NATIVE_PATHS_SHOWN');
  assert(row(labels[3], form).textContent.includes('/opt/oks/venv/bin/python'), 'PYTHON_HELP');
  assert(
    row(labels[4], form).textContent.includes('/opt/oks/engine/document_extraction.py'),
    'SCRIPT_HELP',
  );
  press(row(labels[5], form), labels[6]);
  assert(!p.settings.attachments?.enabled, 'NATIVE_CANCEL_NO_SAVE');
  assert(p.standalone === engine, 'NATIVE_CANCEL_NO_RESTART');
}

async function exerciseIngestionDraft({
  root,
  row,
  press,
  choose,
  visible,
  assert,
  p,
  engine,
  doc,
  section,
}) {
  // Document setup is reachable but disabled until complete; mode-dependent paths.
  openGroup(root, 'extra-documents');
  await new Promise((r) => setTimeout(r, 40));
  press(row('Processing setup'), 'Configure documents');
  const docToggle = row('Enable local document ingestion after Save').querySelector(
    '.checkbox-container',
  );
  assert(docToggle, 'INGESTION_DRAFT_TOGGLE');
  assert(
    !visible(row('PDF processing mode')) &&
      !visible(
        row(
          'Trusted local Python interpreter',
          root().querySelector('#oks-settings-editor-documents'),
        ),
      ) &&
      !visible(row('Local OCR language assets')) &&
      !visible(row('Pinned structured extraction artifacts')),
    'PDF_HIDDEN_WHEN_OFF',
  );
  docToggle.click();
  assert(
    visible(row('PDF processing mode')) &&
      !visible(row('Local OCR language assets')) &&
      !visible(row('Pinned structured extraction artifacts')),
    'TEXT_ONLY_FIELDS',
  );
  choose(row('PDF processing mode'), 'ocr');
  assert(
    visible(row('Local OCR language assets')) &&
      !visible(row('Pinned structured extraction artifacts')),
    'OCR_ONLY_FIELDS',
  );
  choose(row('PDF processing mode'), 'structured');
  assert(
    !visible(row('Local OCR language assets')) &&
      visible(row('Pinned structured extraction artifacts')),
    'STRUCTURED_ONLY_FIELDS',
  );
  choose(row('PDF processing mode'), 'structured-ocr');
  assert(
    visible(row('Local OCR language assets')) &&
      visible(row('Pinned structured extraction artifacts')),
    'STRUCTURED_OCR_FIELDS',
  );
  press(row('Document setup draft'), 'Save setup');
  await new Promise((r) => setTimeout(r, 80));
  assert(
    !p.settings.ingestion.enabled &&
      section('Documents').textContent.includes('absolute trusted local path'),
    'INVALID_INGESTION_ATOMIC',
  );
  press(row('Document setup draft'), 'Cancel');
  assert(doc.activeElement?.dataset.oksFocus === 'documents', 'DOCUMENT_CANCEL_FOCUS');
  assert(!p.settings.ingestion.enabled && p.standalone === engine, 'CANCEL_INGESTION');
}

module.exports = { openGroup, checkNativeSetup, exerciseIngestionDraft };
