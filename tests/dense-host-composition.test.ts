import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiDenseHost } from '../plugin/src/ai/dense-host';
import { DenseHostComposition } from '../plugin/src/search/dense-host-composition';
import { defaultSettings } from '../plugin/src/search/settings';
import { trackReloadDrain } from '../plugin/src/reload-barrier';

function held() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function fixture() {
  const root = '/synthetic-dense-root';
  const barriers = new Map<string, Promise<void>>();
  const adapter = { getBasePath: () => root };
  type Navigator = { invalidate(): void; open(): Promise<void> };
  let navigator: Navigator | undefined;
  const settings = defaultSettings();
  const owner = new DenseHostComposition({
    engine: () => undefined,
    reader: () => undefined,
    adapter: () => adapter,
    isAdapter: (value): value is typeof adapter => value === adapter,
    fileAt: () => null,
    isFile: (_value): _value is { path: string } => false,
    navigator: () => navigator,
    unloaded: () => false,
    settingsChanging: () => false,
    settings: () => settings,
    sharedFence: () => false,
    pathAllowed: () => false,
    scopeCurrent: () => false,
    rootPath: () => root,
    pluginId: () => 'synthetic-dense',
    storageBarriers: barriers,
    trackStorageDrain: (work, key) => trackReloadDrain(barriers, key ?? root, work),
    policySelected: () => false,
    policyPort: () => assert.fail('no policy admission in the retirement test'),
  });
  return {
    owner,
    root,
    barriers,
    setNavigator: (next: Navigator) => {
      navigator = next;
    },
  };
}

test('GC-02 Dense close reserves exact owner before callback and cannot clear successor barrier', async () => {
  const f = fixture();
  const oldGate = held(),
    successorGate = held();
  let oldCloses = 0,
    successorCloses = 0;
  // Only the close boundary is substituted; the composition and barrier are real.
  const successor = {
    close: () => {
      successorCloses++;
      return successorGate.promise;
    },
  } as ApiDenseHost;
  f.owner.current = {
    close: () => {
      oldCloses++;
      assert.equal(f.owner.current, undefined);
      assert.ok(f.barriers.get(f.root));
      f.owner.current = successor;
      return oldGate.promise;
    },
  } as ApiDenseHost;
  const first = f.owner.reserveClose();
  assert.equal(f.owner.current, undefined);
  assert.equal(oldCloses, 0);
  assert.equal(f.barriers.get(f.root), first.drain);
  first.start();
  first.start();
  assert.equal(oldCloses, 1);
  assert.equal(f.owner.current, successor);
  const next = f.owner.reserveClose();
  assert.equal(f.barriers.get(f.root), next.drain);
  next.start();
  next.start();
  assert.equal(successorCloses, 1);
  oldGate.release();
  await first.drain;
  assert.equal(f.barriers.get(f.root), next.drain);
  successorGate.release();
  await next.drain;
  assert.equal(f.barriers.has(f.root), false);
  assert.equal(f.owner.current, undefined);
});

test('GC-02 failed Dense predecessor stays a denied storage handoff even after replacement close', async () => {
  const f = fixture();
  const failure = new Error('synthetic close failure');
  f.owner.current = {
    close: () => {
      throw failure;
    },
  } as unknown as ApiDenseHost;
  const first = f.owner.reserveClose();
  first.start();
  await assert.rejects(first.drain, (error) => error === failure);
  f.owner.current = { close: async () => {} } as ApiDenseHost;
  const next = f.owner.reserveClose();
  next.start();
  await assert.rejects(next.drain, (error) => error === failure);
  assert.equal(f.barriers.get(f.root), next.drain);
  assert.equal(f.owner.current, undefined);
});

test('GC-02 navigation retirement retries the interrupted owner before a replacement', () => {
  const f = fixture();
  const events: string[] = [];
  let fail = true;
  f.setNavigator({
    invalidate: () => {
      assert.equal(f.owner.ui.authority.ownershipVisible(), false);
      events.push('old');
      if (fail) throw new Error('synthetic navigation retirement');
    },
    open: async () => {},
  });
  const machine = f.owner.machine.invalidate.bind(f.owner.machine);
  const ui = f.owner.ui.invalidate.bind(f.owner.ui);
  f.owner.machine.invalidate = (retireUi) => {
    events.push('machine');
    machine(retireUi);
  };
  f.owner.ui.invalidate = () => {
    events.push('ui');
    ui();
  };
  assert.throws(() => f.owner.revoke(), /synthetic navigation retirement/);
  assert.deepEqual(events, ['old', 'machine', 'ui']);
  f.setNavigator({
    invalidate: () => {
      events.push('new');
    },
    open: async () => {},
  });
  fail = false;
  f.owner.revoke();
  assert.deepEqual(events, ['old', 'machine', 'ui', 'old', 'new', 'machine', 'ui']);
});
