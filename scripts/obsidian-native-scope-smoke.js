async (phase) => {
  // Executed exclusively in the disposable, no-route host of obsidian-host-smoke.sh.
  const assert = (condition, label) => {
    if (!condition) throw Error('HS_NATIVE_' + label);
  };
  const get = () => app.plugins.plugins['oks-synthetic-evidence'];
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ready = async (previous) => {
    for (let i = 0; i < 100; i++) {
      const p = get(),
        engine = p?.standalone;
      if (engine && engine !== previous) {
        await engine.whenIdle();
        if (p.standalone === engine && engine.status().status === 'ready') return p;
      }
      await delay(50);
    }
    throw Error('HS_NATIVE_READY_' + (get()?.standaloneError ?? 'unavailable'));
  };
  const names = [
    'ScopeFile.md',
    'ScopeHidden/one.md',
    'ScopeHidden/nested/two.md',
    'ScopeHidden-other/allowed.md',
    'Pattern.scopeprivate.md',
    'ScopeSibling.md',
  ];
  const rules = ['ScopeFile.md', 'ScopeHidden/', '/\\.scopeprivate\\.md$/'];
  const forbidden = new Set([names[0], names[1], names[2], names[4]]);
  const allowed = names.filter((name) => !forbidden.has(name)).sort();
  const raw = '---\nscore: 17\n---\n# Scope synthetic\nHSNATIVE common marker.\n';
  const query = async (p, properties = false) => {
    const request = {
      protocolVersion: 2,
      requestId: 'hs-native',
      query: properties ? '' : 'HSNATIVE common marker.',
      requestedMode: 'lexical',
      limit: 20,
      matchMode: 'literal',
      ...(properties
        ? { predicates: [{ key: 'score', valueType: 'number', operator: 'eq', value: 17 }] }
        : {}),
    };
    const r = await p.api.request({ apiVersion: 1, operation: 'search', request });
    assert(r.ok && r.value.status === 'ok', 'SEARCH_' + (r.error ?? r.value?.error ?? ''));
    return r.value.hits.map((hit) => hit.sourceId).sort();
  };
  const expect = async (p, expected) => {
    assert(JSON.stringify(await query(p)) === JSON.stringify(expected), 'LITERAL');
    assert(JSON.stringify(await query(p, true)) === JSON.stringify(expected), 'PROPERTIES');
  };
  const nativeParity = () => {
    for (const name of names)
      assert(app.metadataCache.isUserIgnored(name) === forbidden.has(name), 'MATCH_' + name);
  };
  const checkReader = async (p) => {
    const reader = p.sourceReader;
    assert(reader?.hardSearchScope?.current(), 'LIVE_LEASE');
    for (const name of names) {
      assert(reader.hardSearchScope.allows(name) === !forbidden.has(name), 'LEASE_MATCH');
      if (forbidden.has(name)) {
        let denied = false;
        try {
          await reader.read(name);
        } catch (e) {
          denied = e?.message === 'SEARCH_SCOPE_RESTRICTED';
        }
        assert(denied, 'READ_DENIAL');
      }
    }
  };
  const policy = {
    version: 'oks-effective-policy-config-v1',
    verifiedAbsent: 'eligible',
    rules: [],
  };
  const preview = async (p, path, eligible) => {
    const file = app.vault.getAbstractFileByPath(path);
    await app.workspace.getLeaf(false).openFile(file);
    // Native editor activation and metadata events may arrive after openFile resolves.
    await delay(250);
    await p.standalone.whenIdle();
    assert(app.workspace.getActiveFile() === file, 'PREVIEW_ACTIVE');
    if (eligible) {
      let decision;
      try {
        decision = await p.previewEffectivePolicy(policy);
      } catch (e) {
        throw Error('HS_NATIVE_PREVIEW_ELIGIBLE_' + e?.message);
      }
      assert(
        decision.reason === 'eligible-absent' && decision.sourceId === path,
        'PREVIEW_ELIGIBLE',
      );
    } else {
      let denied = false;
      try {
        await p.previewEffectivePolicy(policy);
      } catch (e) {
        denied = e?.message === 'SOURCE_REJECTED';
      }
      assert(denied, 'PREVIEW_DENIED');
    }
  };
  const set = async (value) => {
    assert(typeof app.vault.setConfig === 'function', 'NATIVE_SETTING');
    await app.vault.setConfig('userIgnoreFilters', value);
  };
  if (phase === 'change') {
    let p = await ready();
    assert(app.vault.getConfig('userIgnoreFilters') === null, 'DEFAULT');
    for (const folder of ['ScopeHidden', 'ScopeHidden/nested', 'ScopeHidden-other'])
      await app.vault.createFolder(folder);
    for (const name of names) await app.vault.create(name, raw);
    p = await ready();
    await expect(p, [...names].sort());
    let previous = p.standalone;
    const defaultLease = p.nativeExclusions;
    await set([]);
    p = await ready(previous);
    assert(
      Array.isArray(app.vault.getConfig('userIgnoreFilters')) &&
        app.vault.getConfig('userIgnoreFilters').length === 0,
      'EMPTY',
    );
    assert(!defaultLease.scope.current(), 'DEFAULT_RETIRED');
    await expect(p, [...names].sort());
    previous = p.standalone;
    const old = p.nativeExclusions;
    // Observe the actual descriptor boundary across the source handoff. No
    // instrumentation is installed in production; this is a synthetic fixture.
    const proto = Object.getPrototypeOf(p.sourceReader),
      read = proto.readDescriptor,
      reads = [];
    assert(typeof read === 'function', 'DESCRIPTOR_PORT');
    proto.readDescriptor = function (path) {
      reads.push(path);
      return read.call(this, path);
    };
    try {
      await set(rules);
      p = await ready(previous);
      assert(!old.scope.current(), 'OLD_RETIRED');
      nativeParity();
      await expect(p, allowed);
      await checkReader(p);
      assert(
        reads.length > 0 && reads.every((path) => !forbidden.has(path)),
        'NO_EXCLUDED_DESCRIPTOR_READ',
      );
      const r = await p.searchController.open(0);
      assert(r.ok, 'NAVIGATION');
      assert(
        allowed.includes(app.workspace.getMostRecentLeaf()?.view?.file?.path),
        'NAVIGATION_PATH',
      );
      await preview(p, names[0], false);
      for (const kind of ['active-note', 'editor-selection']) {
        let denied = false;
        try {
          await p.openChat(kind);
        } catch (e) {
          denied = e?.message === 'SOURCE_REJECTED';
        }
        assert(denied, 'EDITOR_SCOPE_DENIAL_' + kind);
      }
      await preview(p, names[5], true);
      await p.patchSettings((settings) => {
        settings.graph = {
          state: 'configured',
          mapping: { schemaVersion: 'oks-06b-mapping-v1', rules: [] },
        };
        settings.ai.embedding = {
          state: 'configured',
          transport: 'local',
          origin: 'http://127.0.0.1:1',
          identity: { model: 'fixture', revision: 'v1' },
          limits: {
            timeoutMs: 1500,
            maxInputBytes: 4096,
            maxCandidates: 8,
            maxOutputTokens: 32,
            maxConcurrent: 1,
          },
        };
      });
      p = await ready();
      const scope = (sourceId) => ({ mode: 'selected', kind: 'files', sourceIds: [sourceId] });
      const graphRequest = {
        requestId: 'hs3-native-graph',
        query: 'HSNATIVE common marker.',
        limit: 10,
        matchMode: 'literal',
        expansion: { depth: 0, direction: 'outgoing', fanOut: 16, maxExpanded: 32 },
      };
      const graph = await p.searchController.graphSearch({
        ...graphRequest,
        scope: scope(names[5]),
      });
      assert(
        graph.ok &&
          graph.value.candidates.length > 0 &&
          graph.value.candidates.every((x) => x.sourceId === names[5]),
        'GRAPH_ALLOWED',
      );
      assert(
        !(await p.searchController.graphSearch({ ...graphRequest, scope: scope(names[0]) })).ok,
        'GRAPH_EXCLUDED',
      );
      const chatRequest = {
        requestId: 'hs3-native-chat',
        query: 'HSNATIVE common marker.',
        limit: 5,
        matchMode: 'literal',
      };
      const chat = await p.searchController.startScopedChatRetrieval(scope(names[5]), chatRequest)
        .result;
      assert(
        chat.ok &&
          chat.value.hits.length > 0 &&
          chat.value.hits.every((x) => x.sourceId === names[5]),
        'SCOPED_ALLOWED',
      );
      const denied = await p.searchController.startScopedChatRetrieval(scope(names[0]), chatRequest)
        .result;
      assert(!denied.ok || denied.value.hits.length === 0, 'SCOPED_EXCLUDED');
      const space = {
        model: 'fixture',
        revision: 'v1',
        dimension: 3,
        normalization: 'unit-l2',
        serializationId: 'utf8-verbatim-v1',
        queryInstructionId: 'identity-v1',
        documentInstructionId: 'identity-v1',
      };
      const before = reads.length;
      let denseDenied = false;
      try {
        await p.denseHost.prepare({ kind: 'rebuild', paths: [names[0]], space });
      } catch {
        denseDenied = true;
      }
      assert(denseDenied && reads.length === before, 'DENSE_EXCLUDED_BEFORE_READ');
      const dense = await p.denseHost.prepare({ kind: 'rebuild', paths: [names[5]], space });
      assert(
        dense.evidence.length > 0 && dense.evidence.every((x) => x.sourceId === names[5]),
        'DENSE_PREVIEW_ALLOWED',
      );
      // Deliberately do not confirm or dispatch any provider operation.
      for (const [operation, code] of [
        [() => p.ingestAdvancedPath(names[0]), 'ADVANCED_UNAVAILABLE'],
        [() => p.indexAdvancedPath(names[0]), 'MODEL_UNAVAILABLE'],
        [
          () => p.searchAdvanced({ query: 'synthetic', requestedMode: 'lexical', limit: 1 }),
          'MODEL_UNAVAILABLE',
        ],
      ]) {
        let denied = false;
        try {
          await operation();
        } catch (e) {
          denied = e?.message === code;
        }
        assert(denied, 'LEGACY_DENY_' + code);
      }
      assert(
        reads.every((path) => !forbidden.has(path)),
        'NO_EXCLUDED_PREVIEW_READ',
      );
      const moving = app.vault.getAbstractFileByPath(names[5]);
      await app.vault.rename(moving, 'ScopeHidden/moved.md');
      await delay(150);
      p = await ready();
      await expect(
        p,
        allowed.filter((x) => x !== names[5]),
      );
      await app.vault.rename(moving, names[5]);
      await delay(150);
      p = await ready();
      await expect(p, allowed);
      await app.vault.delete(moving);
      await delay(150);
      p = await ready();
      await expect(
        p,
        allowed.filter((x) => x !== names[5]),
      );
      await app.vault.create(names[5], raw);
      await delay(150);
      p = await ready();
      await expect(p, allowed);
      assert(
        reads.every((path) => !forbidden.has(path) && path !== 'ScopeHidden/moved.md'),
        'NO_EXCLUDED_LIFECYCLE_READ',
      );
      await p.patchSettings((settings) => {
        settings.enabled = false;
      });
      assert(!p.standalone, 'DISABLED');
      await p.patchSettings((settings) => {
        settings.enabled = true;
      });
      p = await ready();
      await expect(p, allowed);
      globalThis.__oksNativeScopeOldParser = p.standalone.parser;
    } finally {
      proto.readDescriptor = read;
    }
    return 'OBSIDIAN_NATIVE_SCOPE_CHANGE_PASS: default empty file folder descendant pattern sibling literal Properties descriptor denial navigation effective preview Graph scoped retrieval editor Dense preflight legacy denial rename delete replacement disable re-enable';
  }
  if (phase === 'reload') {
    let p = await ready();
    assert(globalThis.__oksNativeScopeOldParser?.stopped === true, 'OLD_WORKER_STOPPED');
    nativeParity();
    await expect(p, allowed);
    await checkReader(p);
    const previous = p.standalone,
      old = p.nativeExclusions;
    await set([]);
    p = await ready(previous);
    assert(!old.scope.current(), 'RELOAD_LEASE_RETIRED');
    await expect(p, [...names].sort());
    const all = p.standalone;
    await set(rules);
    p = await ready(all);
    await expect(p, allowed);
    return 'OBSIDIAN_NATIVE_SCOPE_RELOAD_PASS: restored restricted generation old worker stopped newly eligible recovery change-back';
  }
  if (phase === 'restart') {
    let p = await ready();
    nativeParity();
    await expect(p, allowed);
    await checkReader(p);
    await preview(p, names[0], false);
    await preview(p, names[5], true);
    // Local read-only Settings interaction on the disposable Markdown file.
    const source = app.vault.getAbstractFileByPath(names[5]),
      original = await app.vault.read(source);
    app.setting.open();
    await delay(400);
    app.setting.openTabById(p.manifest.id);
    await delay(400);
    try {
      const section = () =>
        [...app.setting.activeTab.containerEl.querySelectorAll('section')].find((el) =>
          ['Read-only processing policy', 'Политика обработки без изменения заметок'].includes(
            el.getAttribute('aria-label'),
          ),
        );
      const action = () =>
        [...section().querySelectorAll('button')].find((el) =>
          ['Preview active note', 'Проверить активную заметку'].includes(el.textContent),
        );
      const edit = (decision) => {
        const draft = section()?.querySelector('textarea');
        assert(draft, 'POLICY_UI_DRAFT');
        draft.value = JSON.stringify({ ...policy, verifiedAbsent: decision });
        draft.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const expectDecision = async (reason) => {
        const button = action();
        assert(button, 'POLICY_UI_BUTTON');
        button.click();
        for (let i = 0; i < 80 && !section()?.textContent.includes(reason); i++) await delay(50);
        assert(section()?.textContent.includes(reason), 'POLICY_UI_' + reason);
      };
      section().closest('details').open = true;
      edit('denied');
      await expectDecision('default-denied');
      edit('eligible');
      assert(!section().textContent.includes('default-denied'), 'POLICY_UI_CLEAR_OLD');
      await expectDecision('eligible-absent');
      edit('denied');
      assert(!section().textContent.includes('eligible-absent'), 'POLICY_UI_CLEAR_ELIGIBLE');
      assert((await app.vault.read(source)) === original, 'POLICY_UI_ORIGINAL_UNCHANGED');
    } finally {
      app.setting.close();
    }
    const prior = p.standalone;
    await set([]);
    p = await ready(prior);
    await expect(p, [...names].sort());
    return 'OBSIDIAN_NATIVE_SCOPE_RESTART_PASS: persisted native restriction recovered generation and newly eligible originals; settings UI local read-only preview and draft invalidation';
  }
  throw Error('HS_NATIVE_UNKNOWN_PHASE');
};
