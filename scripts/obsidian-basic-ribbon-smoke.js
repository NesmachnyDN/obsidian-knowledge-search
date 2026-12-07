// Disposable real host only; use the existing mounted search view and native ribbon.
(async () => {
  const assert = (condition, code) => {
    if (!condition) throw new Error('BASIC_RIBBON_' + code);
  };
  const leaves = () => app.workspace.getLeavesOfType('oks-standalone-search');
  const ribbon = [...document.querySelectorAll('.side-dock-ribbon-action')].find((item) =>
    ['Open OKS search', 'Открыть поиск OKS'].includes(item.getAttribute('aria-label')),
  );
  assert(ribbon, 'MISSING');
  assert(ribbon.getBoundingClientRect().width > 0, 'HIDDEN');
  assert(ribbon.getBoundingClientRect().height > 0, 'HIDDEN');
  const wait = async (predicate) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      assert(Date.now() < deadline, 'TIMEOUT');
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };
  ribbon.click();
  await wait(() => leaves().length === 1);
  const leaf = leaves()[0];
  const root = leaf.view.contentEl;
  await wait(() => root.getBoundingClientRect().width > 0);
  assert(root.querySelector('.oks-query'), 'QUERY');
  assert(root.querySelector('.oks-status').textContent.includes('Lexical: ready'), 'INDEX_READY');
  assert(
    root.querySelector('fieldset legend').textContent.includes('enable in Settings'),
    'FILTER_GUIDANCE',
  );
  const file = app.vault.getAbstractFileByPath('first.md');
  await app.workspace.getLeaf('tab').openFile(file);
  ribbon.click();
  await wait(() => app.workspace.getMostRecentLeaf() === leaf);
  assert(leaves().length === 1, 'DUPLICATE_VIEW');
  assert(leaves()[0] === leaf, 'VIEW_REPLACED');
  return 'OBSIDIAN_BASIC_RIBBON_PASS: visible native icon, query, ready index, filter guidance, reused view';
})();
