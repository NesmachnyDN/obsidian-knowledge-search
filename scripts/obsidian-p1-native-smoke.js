async (phase) => {
  // Only the disposable native-text profile; no production Vault or OCR claim.
  const assert = (ok, code) => {
    if (!ok) throw Error('P1_NATIVE_' + code);
  };
  assert(
    process.env.OKS_P1_NATIVE_TEST === '1' &&
      process.env.tmp &&
      app.vault.adapter.getBasePath() === process.env.tmp + '/vault',
    'SYNTHETIC_ONLY',
  );
  const get = () => app.plugins.plugins['oks-synthetic-evidence'];
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ready = async (previous) => {
    const deadline = Date.now() + 115000;
    while (Date.now() < deadline) {
      const p = get(),
        engine = p?.standalone;
      if (engine && engine !== previous) {
        await engine.whenIdle();
        const state = engine.status();
        if (p.standalone === engine && !state.busy && ['ready', 'degraded'].includes(state.status))
          return p;
      }
      await delay(100);
    }
    throw Error('P1_NATIVE_READY');
  };
  const query = async (p, text, extra = {}) => {
    const request = {
      protocolVersion: 2,
      requestId: 'synthetic-p1-native',
      query: text,
      requestedMode: 'lexical',
      limit: 50,
      matchMode: 'literal',
      ...extra,
    };
    const response = await p.api.request({ apiVersion: 1, operation: 'search', request });
    assert(
      response.ok &&
        response.value.executedMode === 'lexical' &&
        response.value.status !== 'failed',
      'LEXICAL',
    );
    return response.value;
  };
  let p = await ready();
  if (phase === 'initial') {
    const old = p.standalone;
    await app.vault.setConfig('userIgnoreFilters', ['hidden.pdf']);
    p = await ready(old);
    await p.updateSettings({
      ...p.settings,
      propertiesEnabled: true,
      attachments: {
        enabled: true,
        interpreter: process.env.OKS_P1_PYTHON,
        entry: process.env.repo + '/engine/document_extraction.py',
      },
    });
    p = await ready();
  }
  assert(p.settings.attachments?.enabled, 'EXPLICIT_OPT_IN');
  const coverage = p.standalone.status().attachmentCoverage;
  assert(
    coverage?.ocr === 'unavailable' &&
      coverage.pdf.ok + coverage.pdf.partial >= 2 &&
      coverage.docx.ok + coverage.docx.partial === 2,
    'COVERAGE_' + JSON.stringify(coverage),
  );
  assert(p.sourceReader.hardSearchScope.allows('hidden.pdf') === false, 'HARD_SCOPE');
  const mixed = await query(p, 'CIRCUIT-440');
  assert(
    JSON.stringify([...new Set(mixed.hits.map((hit) => hit.sourceId))].sort()) ===
      JSON.stringify([
        'b11.pdf',
        'b12.docx',
        'book.xlsx',
        'deck.pptx',
        'm11.md',
        'model.archimate',
        'notes.txt',
        'table.csv',
      ]),
    'MIXED',
  );
  assert(new Set(mixed.hits.map((hit) => hit.indexGenerationId)).size === 1, 'GENERATION');
  const fs = require('node:fs');
  const oracle = JSON.parse(
    fs.readFileSync(process.env.repo + '/benchmarks/multiformat/oracle-p1-documents.json', 'utf8'),
  );
  let count = 0;
  for (const item of oracle.positive.filter((item) => item.format !== 'pdf-scan')) {
    for (const judgment of item.judgments) {
      const r = await query(p, judgment.query);
      const hit = r.hits.find((hit) => hit.sourceId === item.source);
      assert(
        hit && hit.originalExcerpt.toLowerCase().includes(judgment.query.toLowerCase()),
        'CONTENT_' + item.format,
      );
      const loc = hit.sourceLocators[0];
      if (item.format === 'markdown')
        assert(loc.locatorKind === 'markdown' && loc.lineStart === judgment.line, 'LINE');
      else {
        assert(
          loc.locatorKind === 'native' && loc.byteStart === null && loc.lineStart === null,
          'NATIVE_LOCATOR',
        );
        if (item.format === 'pdf')
          assert(
            loc.locations.some((value) => value.page === judgment.page),
            'PAGE',
          );
        else assert(typeof loc.nativeItemRef === 'string', 'DOCX_ITEM');
      }
      count++;
    }
  }
  const practical = [
    ['book.xlsx', 'xlsx', 'XLSX-CANON', 'sheet:3!A2'],
    ['deck.pptx', 'pptx', 'PPTX-CELL', 'slide:901/shape:6/row:1:col:1/p:1'],
    ['model.archimate', 'archimate', 'ARCH-OWNER', 'id:actor-1/property:1/@value'],
    ['exchange.archimate', 'archimate', 'EXCHANGE-OWNER', 'id:exchange-1/property:1/value:1'],
    ['table.csv', 'csv', 'CSV-CANON', 'row:2:col:2'],
    ['notes.txt', 'txt', 'TXT-CANON', 'line:3'],
  ];
  for (const [path, format, token, item] of practical) {
    const result = await query(p, token);
    const hit = result.hits.find((value) => value.sourceId === path);
    assert(
      hit?.sourceFormat === format &&
        hit.attachmentStatus === 'ok' &&
        hit.originalExcerpt.includes(token),
      'PRACTICAL_CONTENT_' + format,
    );
    assert(hit.sourceLocators[0]?.nativeItemRef === item, 'PRACTICAL_LOCATOR_' + format);
    assert(hit.indexGenerationId === mixed.hits[0].indexGenerationId, 'PRACTICAL_GENERATION');
    await p.standalone.verifyAttachmentHit(hit);
    count++;
  }
  assert((await query(p, 'ABSENT-999')).hits.length === 0, 'NEGATIVE');
  assert((await query(p, 'SCAN-451')).hits.length === 0, 'NO_OCR_CLAIM');
  const predicates = [{ key: 'project', valueType: 'string', operator: 'eq', value: 'synthetic' }];
  const filtered = await query(p, 'АРХИВ-442', { predicates });
  const native = filtered.hits.find((hit) => hit.sourceId === 'b11.pdf');
  assert(
    native?.linkedCards?.some((card) => card.sourceId === 'card.md') &&
      native.properties.length === 0,
    'LINKED_FILTER',
  );
  const restricted = await query(p, 'АРХИВ-442', { predicates, scope: ['b11.pdf'] });
  assert(restricted.hits.length === 0, 'NO_OUT_OF_SCOPE_CARD');
  if (phase === 'initial') {
    await p.openSearch();
    const root = app.workspace.getLeavesOfType('oks-standalone-search')[0]?.view?.contentEl;
    assert(root?.isConnected, 'UI');
    const input = root.querySelector('.oks-query');
    input.value = 'АРХИВ-442';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    root.querySelector('.oks-submit').click();
    const deadline = Date.now() + 15000;
    while (!root.querySelector('.oks-open-related-card') && Date.now() < deadline) await delay(50);
    assert(
      root.querySelector('.oks-open-source')?.textContent.includes('page 2'),
      'UI_PDF_LOCATOR',
    );
    assert(
      root.querySelector('.oks-open-related-card')?.textContent.includes('card.md'),
      'UI_CARD',
    );
    root.querySelector('.oks-open-source').click();
    while (
      app.workspace.getMostRecentLeaf()?.view?.file?.path !== 'b11.pdf' &&
      Date.now() < deadline
    )
      await delay(50);
    assert(app.workspace.getMostRecentLeaf()?.view?.file?.path === 'b11.pdf', 'PDF_FILE_OPEN');
    await p.openSearch();
    const response = await query(p, 'АРХИВ-442');
    const idx = response.hits.findIndex((hit) => hit.sourceId === 'b11.pdf');
    assert(
      (await p.searchController.openRelatedCard(idx, 0, response.hits[idx])).ok,
      'CARD_NAVIGATION',
    );
    assert(app.workspace.getMostRecentLeaf()?.view?.file?.path === 'card.md', 'CARD_OPEN');
    p = await ready();
    const generation = p.standalone.status().generationId;
    assert(typeof generation === 'string', 'INITIAL_GENERATION');
    fs.writeFileSync(process.env.tmp + '/p1-generation.json', JSON.stringify({ generation }), {
      mode: 0o600,
    });
  } else {
    const previous = JSON.parse(
      fs.readFileSync(process.env.tmp + '/p1-generation.json', 'utf8'),
    ).generation;
    const current = p.standalone.status().generationId;
    assert(
      current === previous,
      'RELOAD_GENERATION_' +
        JSON.stringify({ previous, current, coverage: p.standalone.status().attachmentCoverage }),
    );
  }
  return (
    'OBSIDIAN_P1_NATIVE_PASS: ' +
    phase +
    ' held-out judgments=' +
    count +
    ' mixed=true scope=true card=true OCR=unavailable'
  );
};
