import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HostPresentation } from '../plugin/src/search/host-presentation';
import { openPinnedHostChat } from '../plugin/src/search/host-chat-opening';
import type { ScopeSelector } from '../plugin/src/standalone/chat-scope';

type Leaf = {
  view: unknown;
  setViewState(state: { readonly type: string; readonly active: boolean }): Promise<void>;
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  return { promise: new Promise<void>((done) => (resolve = done)), resolve };
}

function fixture() {
  const registrationOrder: string[] = [];
  const registrations = new Map<string, (leaf: unknown) => unknown>();
  const commands: { id: string; callback: () => void }[] = [];
  const ribbons: { icon: string; label: string; callback: () => void }[] = [];
  const leaves = new Map<string, Leaf[]>();
  const revealed: Leaf[] = [];
  const host = {
    registerView: (type: string, factory: (leaf: unknown) => unknown) => {
      registrationOrder.push(type);
      registrations.set(type, factory);
    },
    addRibbonIcon: (icon: string, label: string, callback: () => void) => {
      ribbons.push({ icon, label, callback });
    },
    addCommand: (command: { id: string; name: string; callback: () => void }) => {
      registrationOrder.push(command.id);
      commands.push(command);
    },
  };
  const workspace = {
    getLeavesOfType: (type: string) => leaves.get(type) ?? [],
    getLeaf: (_kind: 'tab') => {
      const leaf: Leaf = { view: undefined, setViewState: async () => {} };
      return leaf;
    },
    revealLeaf: async (leaf: Leaf) => {
      revealed.push(leaf);
    },
  };
  return {
    presentation: new HostPresentation(host as never, () => workspace as never),
    registrations,
    registrationOrder,
    commands,
    ribbons,
    leaves,
    revealed,
  };
}

test('presentation registers existing views and shared search command/ribbon callback', async () => {
  const f = fixture();
  const search = (() => ({ kind: 'search' })) as never;
  const chat = (() => ({ kind: 'chat' })) as never;
  let opened = 0;
  f.presentation.registerViews(
    { type: 'search', factory: search },
    { type: 'chat', factory: chat },
    async () => {
      opened++;
    },
    'Open OKS search',
  );
  assert.deepEqual(f.registrationOrder, ['search', 'open-standalone-search', 'chat']);
  assert.equal(f.registrations.get('search'), search);
  assert.equal(f.registrations.get('chat'), chat);
  f.commands[0]!.callback();
  await Promise.resolve();
  assert.equal(opened, 1);
  assert.equal(f.ribbons.length, 1);
  assert.equal(f.ribbons[0]!.icon, 'file-search');
  assert.equal(f.ribbons[0]!.label, 'Open OKS search');
  assert.equal(f.ribbons[0]!.callback, f.commands[0]!.callback);
  f.ribbons[0]!.callback();
  await Promise.resolve();
  assert.equal(opened, 2);
});

test('superseded chat opening neither applies scope nor reveals its leaf', async () => {
  const f = fixture();
  const waiting = deferred();
  const chat = { kind: 'chat' };
  const leaf: Leaf = {
    view: undefined,
    setViewState: async () => {
      await waiting.promise;
      leaf.view = chat;
    },
  };
  f.leaves.set('chat', [leaf]);
  const first = f.presentation.beginChat();
  const opening = f.presentation.openChat(
    'chat',
    { pinned: () => f.presentation.current(first), current: () => f.presentation.current(first) },
    { path: 'synthetic.md' },
    (view): view is typeof chat => view === chat,
    () => assert.fail('a superseded chat must not receive a host scope'),
  );
  f.presentation.beginChat();
  waiting.resolve();
  assert.equal(await opening, false);
  assert.deepEqual(f.revealed, []);
});

test('closed presentation fences a pending search reveal and chat scope', async () => {
  const f = fixture();
  const waiting = deferred();
  const searchLeaf: Leaf = {
    view: undefined,
    setViewState: async () => waiting.promise,
  };
  f.leaves.set('search', [searchLeaf]);
  const opening = f.presentation.openSearch('search');
  f.presentation.close();
  waiting.resolve();
  await opening;
  const fence = f.presentation.beginChat();
  assert.equal(
    await f.presentation.openChat(
      'chat',
      { pinned: () => f.presentation.current(fence), current: () => f.presentation.current(fence) },
      {},
      (view): view is unknown => view !== undefined,
      () => assert.fail('closed presentation'),
    ),
    false,
  );
  assert.deepEqual(f.revealed, []);
});

test('chat rechecks the exact editor pin after layout and omits reveal if apply invalidates authority', async () => {
  const f = fixture();
  const chat = { kind: 'chat' };
  let pinned = true;
  let current = true;
  const leaf: Leaf = {
    view: undefined,
    setViewState: async () => {
      pinned = false;
      leaf.view = chat;
    },
  };
  f.leaves.set('chat', [leaf]);
  const guards = { pinned: () => pinned, current: () => current };
  const isChat = (view: unknown): view is typeof chat => view === chat;
  assert.equal(
    await f.presentation.openChat('chat', guards, {}, isChat, () => assert.fail()),
    false,
  );
  pinned = true;
  assert.equal(
    await f.presentation.openChat('chat', guards, {}, isChat, () => {
      current = false;
    }),
    true,
  );
  assert.deepEqual(f.revealed, []);
});

test('GC-02 superseded editor capture cannot apply a stale chat scope after bytes settle', async () => {
  const f = fixture();
  const chat = { kind: 'chat' };
  const leaf: Leaf = { view: chat, setViewState: async () => assert.fail('already mounted') };
  f.leaves.set('chat', [leaf]);
  const file = { path: 'fixture.md' };
  const text = '# Synthetic\n';
  const editor = { getValue: () => text, listSelections: () => [] };
  const view = { file, editor };
  const waiting = deferred();
  let reads = 0;
  const reader = {
    read: async () => {
      reads++;
      await waiting.promise;
      return Buffer.from(text);
    },
  };
  const applied: ScopeSelector[] = [];
  const host = {
    presentation: f.presentation,
    sourceRevision: () => 1,
    sourceCurrent: (revision: number) => revision === 1,
    unloaded: () => false,
    settingsChanging: () => false,
    reader: () => reader,
    activeView: () => view as never,
    isFile: (value: unknown): value is typeof file => value === file,
    fileAt: () => file,
    pathAllowed: () => true,
    chatType: 'chat',
    isChatView: (value: unknown): value is typeof chat => value === chat,
    applyScope: (_view: typeof chat, scope: ScopeSelector) => {
      applied.push(scope);
    },
  };
  const stale = openPinnedHostChat('active-note', host);
  assert.equal(reads, 1);
  const fresh = openPinnedHostChat('active-note', host);
  assert.equal(reads, 2);
  waiting.resolve();
  await assert.rejects(stale, { message: 'SOURCE_CHANGED' });
  await fresh;
  assert.deepEqual(applied, [{ mode: 'selected', kind: 'active-note', sourceId: file.path }]);
  assert.deepEqual(f.revealed, [leaf]);
});
