(async () => {
  const p = app.plugins.plugins['oks-synthetic-evidence'];
  const assert = (ok, code) => {
    if (!ok) throw Error('CHAT_HOST_' + code);
  };
  const wait = async (fn, code) => {
    const end = Date.now() + 7000;
    for (;;) {
      const value = fn();
      if (value) return value;
      assert(Date.now() < end, code);
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  const root = () => app.workspace.getLeavesOfType('oks-native-chat')[0]?.view.contentEl;
  assert(
    p && process.env.tmp && app.vault.adapter.getBasePath() === process.env.tmp + '/vault',
    'SYNTHETIC_ONLY',
  );
  const ru = {
    Cancel: 'Отменить',
    'Selected source paths': 'Пути выбранных источников',
    'No eligible sources in this scope. Choose another scope or check indexing.':
      'В этой области нет доступных источников. Измените область или проверьте индекс.',
    'Choose and apply a valid search scope.': 'Выберите и примените корректную область поиска.',
    'No scope selected': 'Область поиска не выбрана',
    Question: 'Вопрос',
    Scope: 'Область',
    'Find sources': 'Найти источники',
    'Apply scope': 'Применить область',
    'Review data for AI answer': 'Проверить данные для ответа ИИ',
    'Review request': 'Просмотреть запрос',
    Classification: 'Классификация',
    'Send once': 'Отправить один раз',
    'Answer ready.': 'Ответ готов.',
    Quotation: 'Цитата',
    Inference: 'Вывод',
    'New chat': 'Новый чат',
    'Scope path or property': 'Путь или свойство',
  };
  const match = (actual, en) => actual === en || actual === ru[en];
  const control = (label) => {
    const el = [...root().querySelectorAll('[aria-label]')].find((e) =>
      match(e.getAttribute('aria-label'), label),
    );
    assert(el, 'CONTROL_' + label);
    return el;
  };
  const button = (text) => {
    const el = [...root().querySelectorAll('button')].find((e) => match(e.textContent, text));
    assert(el, 'BUTTON_' + text);
    return el;
  };
  const find = (text) =>
    [...root().querySelectorAll('*')].find((el) => match(el.textContent, text));
  const set = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const locale = process.env.OKS_CHAT_EXPECTED_LOCALE;
  assert(['en', 'ru'].includes(locale), 'LOCALE_CONFIG');
  const key = (el, key, extra = {}) => {
    const event = new el.ownerDocument.defaultView.KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };
  async function createCapture(doc, visual) {
    const wasDark = doc.body.classList.contains('theme-dark');
    const theme = (dark) => {
      doc.body.classList.toggle('theme-dark', dark);
      doc.body.classList.toggle('theme-light', !dark);
    };
    let win;
    if (visual) {
      root().dataset.oksChatVisual = 'synthetic';
      for (const candidate of require('@electron/remote').BrowserWindow.getAllWindows()) {
        if (
          await candidate.webContents
            .executeJavaScript("!!document.querySelector('[data-oks-chat-visual=synthetic]')")
            .catch(() => false)
        ) {
          win = candidate;
          break;
        }
      }
      assert(win, 'VISUAL_WINDOW');
    }
    const capture = async (name) => {
      if (!win) return;
      await new Promise((r) => setTimeout(r, 100));
      const png = (await win.webContents.capturePage()).toPNG();
      assert(png.length > 10000, 'VISUAL_CAPTURE_' + name);
      require('node:fs').writeFileSync(visual + '/' + name + '.png', png, {
        flag: 'wx',
        mode: 0o600,
      });
    };
    const themedCapture = async (name) => {
      try {
        for (const dark of [false, true]) {
          theme(dark);
          assert(doc.body.classList.contains(dark ? 'theme-dark' : 'theme-light'), 'THEME');
          await capture(name + '-' + (dark ? 'dark' : 'light'));
        }
      } finally {
        theme(wasDark);
      }
    };
    return themedCapture;
  }
  async function checkLayout(
    layout,
    composer,
    stream,
    panel,
    options,
    metadata,
    question,
    themedCapture,
  ) {
    assert(
      layout && composer && stream && panel.open && !options.open && metadata.hidden,
      'UX_DEFAULTS',
    );
    assert(
      getComputedStyle(layout).display === 'flex' && getComputedStyle(stream).overflowY === 'auto',
      'UX_STYLES',
    );
    assert(
      question.getBoundingClientRect().width > composer.getBoundingClientRect().width * 0.8,
      'UX_COMPOSER_WIDTH',
    );
    assert(
      composer.getBoundingClientRect().top >= stream.getBoundingClientRect().bottom - 1,
      'UX_COMPOSER_POSITION',
    );
    await themedCapture('initial');
    const oldWidth = layout.style.maxWidth,
      oldHeight = layout.style.height;
    try {
      layout.style.maxWidth = '320px';
      layout.style.height = '300px';
      set(control('Scope'), 'properties');
      assert(!metadata.hidden && getComputedStyle(metadata).display === 'grid', 'UX_METADATA');
      const bounds = layout.getBoundingClientRect();
      for (const el of layout.querySelectorAll('input,textarea,select,button')) {
        const box = el.getBoundingClientRect();
        if (box.width && box.height)
          assert(
            box.left >= bounds.left - 2 && box.right <= bounds.right + 2,
            'UX_NARROW_OVERFLOW',
          );
      }
      assert(layout.scrollHeight > layout.clientHeight, 'UX_SHORT_SCROLL');
      layout.scrollTop = layout.scrollHeight;
      const bottom = layout.getBoundingClientRect().bottom;
      assert(composer.getBoundingClientRect().bottom <= bottom + 2, 'UX_SHORT_COMPOSER_REACHABLE');
      layout.scrollTop = 0;
      await themedCapture('short-scope');
      layout.scrollTop = layout.scrollHeight;
      await themedCapture('short-composer');
      set(control('Scope'), '');
      assert(metadata.hidden, 'UX_HIDE_METADATA');
    } finally {
      layout.style.maxWidth = oldWidth;
      layout.style.height = oldHeight;
      layout.scrollTop = 0;
    }
  }
  const old = p.settings;
  const a = await app.vault.create('chat-a.md', 'REQ-OKS-GENERATION: alpha\n');
  const b = await app.vault.create('chat-b.md', 'REQ-OKS-GENERATION: beta\n');
  try {
    await p.updateSettings({
      ...p.settings,
      ai: {
        ...p.settings.ai,
        generation: {
          state: 'configured',
          transport: 'local',
          origin: 'http://127.0.0.1:18765',
          identity: { model: 'synthetic-generator', revision: 'fixture-v1' },
          limits: {
            timeoutMs: 3000,
            maxInputBytes: 4096,
            maxCandidates: 2,
            maxOutputTokens: 128,
            maxConcurrent: 1,
          },
        },
      },
    });
    await new Promise((r) => setTimeout(r, 300));
    await p.standalone.whenIdle();
    await p.openChat();
    await wait(root, 'VIEW');
    await wait(() => find('No scope selected'), 'DEFAULT_DENY');
    const layout = root().querySelector('.oks-chat-layout');
    const composer = root().querySelector('.oks-chat-composer');
    const stream = root().querySelector('.oks-chat-stream');
    const panel = root().querySelector('.oks-chat-panel');
    const options = root().querySelector('.oks-chat-options');
    const metadata = panel.querySelector('.oks-chat-fields');
    const question = control('Question');
    assert(
      question.getAttribute('aria-label') === (locale === 'ru' ? 'Вопрос' : 'Question'),
      'EXPECTED_LOCALE',
    );
    const coverage = root().querySelector('.oks-chat-layout > .oks-chat-coverage');
    assert(coverage, 'COVERAGE_ELEMENT');
    const doc = root().ownerDocument;
    const visual = process.env.OKS_NATIVE_CHAT_VISUAL_DIR;
    const themedCapture = await createCapture(doc, visual);
    await checkLayout(layout, composer, stream, panel, options, metadata, question, themedCapture);
    set(control('Question'), 'REQ-OKS-GENERATION');
    assert(key(question, 'Enter'), 'KEYBOARD_SUBMIT');
    assert(find('Choose and apply a valid search scope.'), 'NO_IMPLICIT_WIDE');
    set(control('Scope'), 'folder');
    set(control('Scope path or property'), 'nonexistent-synthetic-folder');
    button('Apply scope').click();
    assert(doc.activeElement === question, 'FOCUS_AFTER_SCOPE');
    assert(key(question, 'Enter'), 'KEYBOARD_EMPTY_SCOPE');
    await wait(
      () => find('No eligible sources in this scope. Choose another scope or check indexing.'),
      'EMPTY_SCOPE_MESSAGE',
    );
    set(control('Scope'), 'vault-wide');
    button('Apply scope').click();
    assert(!panel.open, 'UX_SCOPE_COLLAPSES');
    assert(doc.activeElement === question, 'FOCUS_AFTER_SCOPE');
    assert(
      !key(question, 'Enter', { shiftKey: true }) && !key(question, 'Enter', { isComposing: true }),
      'MULTILINE_AND_IME',
    );
    assert(!root().querySelector('input[type=password]'), 'NO_SHIFT_OR_IME_SEND');
    const prepare = async () => {
      assert(key(question, 'Enter'), 'KEYBOARD_RETRIEVAL');
      const pass = await wait(() => root().querySelector('input[type=password]'), 'RETRIEVE');
      assert(doc.activeElement === pass, 'FOCUS_TOKEN');
      const coverageText = coverage.textContent;
      assert(coverageText && coverage.getClientRects().length, 'COVERAGE_RETRIEVED');
      set(pass, 'fixture-success');
      button('Review data for AI answer').click();
      assert(pass.value === '', 'TOKEN_CLEARED');
      await wait(() => find('Review request'), 'CLASSIFY');
      assert(coverage.textContent === coverageText, 'COVERAGE_CLASSIFY');
      for (const select of [...root().querySelectorAll('select')].filter((e) =>
        match(e.getAttribute('aria-label'), 'Classification'),
      ))
        set(select, 'synthetic');
      button('Review request').click();
      const send = await wait(
        () => [...root().querySelectorAll('button')].find((e) => match(e.textContent, 'Send once')),
        'PREVIEW',
      );
      assert(coverage.textContent === coverageText, 'COVERAGE_PREVIEW');
      assert(doc.activeElement?.tagName === 'H3', 'FOCUS_PREVIEW');
      return send;
    };
    const stale = await prepare();
    await themedCapture('preview');
    question.focus();
    assert(key(question, 'Escape'), 'KEYBOARD_CANCEL');
    stale.click();
    assert(!coverage.textContent && doc.activeElement === question, 'CANCEL_CLEARS_COVERAGE');
    assert(!root().querySelector('input[type=password]'), 'STALE_TOKEN');
    const send = await prepare();
    send.click();
    send.click();
    await wait(() => find('Answer ready.'), 'COMPLETE');
    assert(find('Quotation') && find('Inference'), 'CLAIMS');
    assert(
      !coverage.textContent &&
        root().querySelector('.oks-chat-turn .oks-chat-coverage')?.textContent,
      'COVERAGE_ANSWER',
    );
    assert(doc.activeElement === question, 'FOCUS_ANSWER');
    await themedCapture('answer');
    assert(!root().querySelector('img'), 'TEXT_ONLY');
    assert(
      [...root().querySelectorAll('button')].some((el) => el.textContent === 'chat-a.md'),
      'CITATION',
    );
    send.click();
    button('New chat').click();
    assert(find('No scope selected'), 'RESET');
    set(control('Scope'), 'files');
    set(control('Scope path or property'), 'chat-a.md');
    button('Apply scope').click();
    set(control('Question'), 'REQ-OKS-GENERATION');
    assert(
      root().querySelector('.oks-chat-scope-info li')?.textContent === 'chat-a.md',
      'EXACT_SCOPE_PATH',
    );
    const selected = await prepare();
    selected.click();
    await wait(() => find('Answer ready.'), 'SELECTED');
    assert(find('Quotation') && find('REQ-OKS-GENERATION: alpha'), 'SELECTED_QUOTE');
    assert(!root().textContent.includes('REQ-OKS-GENERATION: beta'), 'SELECTED_EXCLUDED_TEXT');
    assert(
      ![...root().querySelectorAll('button')].some((el) => el.textContent === 'chat-b.md'),
      'SELECTED_EXCLUDED_CITATION',
    );
    const revokedPreview = await prepare();
    const previous = p.standalone;
    await app.vault.setConfig('userIgnoreFilters', ['chat-a.md']);
    await wait(() => p.standalone && p.standalone !== previous, 'NATIVE_SCOPE_HANDOFF');
    await p.standalone.whenIdle();
    await wait(() => find('No scope selected'), 'NATIVE_HISTORY_RETIREMENT');
    revokedPreview.click();
    assert(
      !root().querySelector('input[type=password]') &&
        !root().textContent.includes('REQ-OKS-GENERATION: alpha'),
      'NATIVE_STALE_HISTORY',
    );
    assert(
      !coverage.textContent &&
        !root().querySelector('.oks-chat-turn .oks-chat-coverage') &&
        !root().querySelector('.oks-chat-scope-info li'),
      'NATIVE_STALE_PRESENTATION',
    );
    await app.vault.setConfig('userIgnoreFilters', []);
    await wait(
      () => p.standalone && p.standalone.status().status === 'ready',
      'NATIVE_CHANGE_BACK',
    );
    await p.standalone.whenIdle();
    assert(find('No scope selected'), 'NO_HISTORY_REVIVAL');
    set(control('Scope'), 'files');
    set(control('Scope path or property'), 'chat-a.md');
    button('Apply scope').click();
    set(control('Question'), 'REQ-OKS-GENERATION');
    const stalePreview = await prepare();
    await app.vault.modify(a, 'REQ-OKS-GENERATION: changed\n');
    await wait(() => find('No scope selected'), 'SOURCE_INVALIDATION');
    stalePreview.click();
    assert(!root().querySelector('input[type=password]'), 'STALE_SOURCE');
    app.workspace.detachLeavesOfType('oks-native-chat');
    await wait(() => !root(), 'CLOSE');
    assert(!JSON.stringify(p.settings).includes('fixture-success'), 'TOKEN_NOT_PERSISTED');
    return (
      'OBSIDIAN_NATIVE_CHAT_PASS: locale=' +
      locale +
      '; visual captures=' +
      (visual ? 'light/dark' : 'not requested') +
      '; responsive controls, short pane scroll, localized scope/errors, keyboard/focus, persistent coverage, collapsed scope/options, explicit vault-wide/files, default deny, exact preview, one-shot, stale input/source, plain-text claims, citations, verified history, native exclusion retirement/change-back, close; synthetic loopback only'
    );
  } finally {
    app.workspace.detachLeavesOfType('oks-native-chat');
    await app.vault.delete(a);
    await app.vault.delete(b);
    await p.updateSettings(old);
    await new Promise((r) => setTimeout(r, 250));
    await p.standalone.whenIdle();
    await p.openSearch();
  }
})();
