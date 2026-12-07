// Geometry regression in the real, isolated Settings window, with synthetic JSON only.
function checkEditor(row, doc, assert) {
  const input = row.querySelector('textarea');
  const info = row.querySelector('.setting-item-info');
  const control = row.querySelector('.setting-item-control');
  const bounds = input.getBoundingClientRect();
  const description = info.getBoundingClientRect();
  const style = doc.defaultView.getComputedStyle(input);
  assert(
    bounds.top >= description.bottom - 1 &&
      Math.abs(bounds.left - description.left) <= 2 &&
      Math.abs(bounds.width - control.clientWidth) <= 2 &&
      Math.abs(bounds.width - description.width) <= 2 &&
      bounds.height >= 120,
    'MULTILINE_GEOMETRY',
  );
  assert(style.resize === 'vertical' && style.whiteSpace === 'pre', 'MULTILINE_EDITOR_STYLE');
  assert(input.getAttribute('aria-label'), 'MULTILINE_ACCESSIBLE_NAME');
  const original = input.value;
  try {
    input.value = JSON.stringify({ synthetic: 'x'.repeat(2048) });
    assert(input.scrollWidth > input.clientWidth, 'MULTILINE_INTERNAL_SCROLL');
    assert(row.scrollWidth <= row.clientWidth + 2, 'MULTILINE_ROW_OVERFLOW');
  } finally {
    input.value = original;
  }
}

async function checkMultilineSettings({ root, doc, win, p, wait, assert, capture }) {
  const original = structuredClone(p.settings);
  const choose = async (mode) => {
    const select = root().querySelector('[data-oks-focus=view]');
    select.value = mode;
    select.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
    await wait(() => p.settings.presentationMode === mode && !select.isConnected, 'MODE_REDRAW');
  };
  const dark = doc.body.classList.contains('theme-dark');
  try {
    await choose('expert');
    root().querySelector('[data-oks-group=processing-policy]').open = true;
    const cases = [
      [760, 1, false, 'narrow'],
      [900, 1, false, 'normal'],
      [1200, 1, true, 'wide-dark'],
      [760, 2, true, 'narrow-zoom'],
    ];
    for (const [width, zoom, useDark, name] of cases) {
      win.setSize(width, 700);
      win.webContents.setZoomFactor(zoom);
      doc.body.classList.toggle('theme-dark', useDark);
      doc.body.classList.toggle('theme-light', !useDark);
      await new Promise((resolve) => setTimeout(resolve, 220));
      const rows = [...root().querySelectorAll('.setting-item')].filter((r) =>
        r.querySelector('textarea'),
      );
      assert(rows.length === 3, 'MULTILINE_ALL_EDITORS');
      rows.forEach((row) => checkEditor(row, doc, assert));
      assert(root().scrollWidth <= root().clientWidth + 2, 'MULTILINE_PAGE_OVERFLOW');
      await capture('ru-multiline-' + name, rows[0]);
    }
  } finally {
    doc.body.classList.toggle('theme-dark', dark);
    doc.body.classList.toggle('theme-light', !dark);
    root().querySelector('[data-oks-group=processing-policy]').open = false;
    await choose(original.presentationMode);
  }
  assert(JSON.stringify(p.settings) === JSON.stringify(original), 'MULTILINE_NO_SETTINGS_CHANGE');
}
module.exports = { checkMultilineSettings };
