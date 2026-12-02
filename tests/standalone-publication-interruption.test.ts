import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneError, makeGeneration } from '../plugin/src/standalone/contracts';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import {
  newEngine,
  FIXTURE,
  search,
  setup,
  error,
  changeSource,
  publishSource,
  readGenerationPointer,
  loadPersistedGeneration,
  delayCommit,
  asynchronousGate,
  assertReadyPersistedHit,
} from './helpers/standalone-fixture';
const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');

test('cancellation prevents publication; failed commit keeps committed generation and degrades', async () => {
  const { root, reader, store, cleanup } = await setup();
  const initial = (await store.load()).generation!;
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const enteredGate = new Promise<void>((r) => {
    entered = r;
  });
  let block = true;
  const pause = new Promise<void>((r) => {
    release = r;
  });
  const engine = newEngine(reader, store, async () => {
    if (block) {
      entered();
      await pause;
    }
  });
  try {
    await engine.start();
    await enteredGate;
    engine.cancel();
    block = false;
    release();
    await engine.whenIdle();
    assert.equal(engine.status().generationId, initial.generationId);
    assert.equal(engine.status().error, 'CANCELLED');
    const real = store.commit.bind(store);
    store.commit = async () => {
      throw new StandaloneError('INDEX_IO_ERROR');
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().generationId, initial.generationId);
    assert.equal(engine.status().status, 'degraded');
    assert.equal((await engine.search(search('SSD'))).hits.length, 0);
    store.commit = real;
    engine.rebuild();
    await engine.whenIdle();
    assert.equal((await engine.search(search('GPU'))).hits.length, 1);
  } finally {
    await engine.close();
    await cleanup();
  }
});
test('05D B2 regression: canceled first CURRENT publish removes authenticated orphan before plugin reload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oks05d-standalone-first-cancel-'));
  try {
    await writeFile(join(root, 'fixture.md'), '# Synthetic\\nREQ-LIFE-1\\n');
    const reader = await BoundedVaultReader.open(root, () => ['fixture.md']);
    const dir = join(root, 'derived');
    const store = await GenerationStore.open(dir, reader.rootId);
    const initial = makeGeneration(reader.rootId, []);
    await assert.rejects(
      store.commit(initial, () => {
        throw new StandaloneError('CANCELLED');
      }),
      error('CANCELLED'),
    );
    const names = await fsPromises.readdir(dir);
    assert.equal(names.includes('CURRENT'), false);
    assert.equal(
      names.some((name) => name.startsWith('gen-')),
      false,
      'never leave first unpublished generation to poison a reloaded Standalone',
    );
    const reopened = await GenerationStore.open(dir, reader.rootId);
    const empty = await reopened.load();
    assert.equal(empty.generation, null);
    assert.equal(empty.error, null);
    await reopened.commit(initial);
    assert.equal(
      (await (await GenerationStore.open(dir, reader.rootId)).load()).generation?.generationId,
      initial.generationId,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function delayedPublication() {
  const { root, reader, store, cleanup } = await setup();
  const original = (await store.load()).generation!;
  const gate = delayCommit(store);
  const engine = newEngine(reader, store);
  return {
    reader,
    store,
    cleanup,
    original,
    engine,
    release: gate.release,
    begin: async () => {
      await engine.start();
      await engine.whenIdle();
      await changeSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'GPU'));
      await gate.entered;
    },
  };
}

test('B1: cancel inside a pending store commit vetoes CURRENT and survives restart', async () => {
  const { reader, store, cleanup, original, engine, release, begin } = await delayedPublication();
  try {
    await begin();
    assert.equal(engine.cancel(), true);
    release();
    await engine.whenIdle();
    assert.equal(engine.status().error, 'CANCELLED');
    assert.equal(engine.status().generationId, original.generationId);
    const disk = await loadPersistedGeneration(store, reader);
    assert.equal(disk.generation?.generationId, original.generationId);
    const restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    try {
      await restarted.start();
      assert.equal((await restarted.search(search('SSD'))).hits.length, 0); // Stale SHA suppressed.
      await restarted.whenIdle();
      assert.equal((await restarted.search(search('GPU'))).hits.length, 1);
    } finally {
      await restarted.close();
    }
  } finally {
    release();
    await engine.close();
    await cleanup();
  }
});

test('B1: unload during delayed commit vetoes CURRENT before publication', async () => {
  const { reader, store, cleanup, original, engine, release, begin } = await delayedPublication();
  try {
    await begin();
    const unloading = engine.close();
    release();
    await unloading;
    const persisted = await loadPersistedGeneration(store, reader);
    assert.equal(persisted.generation?.generationId, original.generationId);
  } finally {
    release();
    await engine.close();
    await cleanup();
  }
});

test('B1: cancel at CURRENT rename boundary is deferred, not falsely acknowledged', async () => {
  const { root, reader, store, cleanup } = await setup();
  const commit = store.commit.bind(store);
  let engine: StandaloneEngine;
  let observedBoundary = false;
  store.commit = async (next, beginPublication, onPublished) =>
    commit(
      next,
      () => {
        beginPublication?.(); // The actual store invokes this immediately before rename.
        observedBoundary = true;
        assert.equal(engine.cancel(), false);
        assert.equal(engine.status().error, 'CANCEL_DEFERRED');
      },
      onPublished,
    );
  engine = newEngine(reader, store);
  try {
    await engine.start();
    await engine.whenIdle();
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'GPU'));
    assert.equal(observedBoundary, true);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'CANCEL_DEFERRED');
    const durable = await loadPersistedGeneration(store, reader);
    assert.equal(engine.status().generationId, durable.generation?.generationId);
    assert.equal((await engine.search(search('GPU'))).hits.length, 1);
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
  } finally {
    await engine.close();
    await cleanup();
  }
});

// These cases fault-inject real Node filesystem operations, not GenerationStore.commit.
// The on-disk CURRENT, PREVIOUS and generation files are independently reopened.
test('B3: post-publish GC EACCES with deferred cancel preserves CURRENT and memory, then cleans orphans', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realUnlink = fsPromises.unlink;
  const {
    entered: enteredGc,
    enter: gcEntered,
    held: gcGate,
    release: releaseGc,
  } = asynchronousGate();
  let restart: StandaloneEngine | null = null;
  let injected = false;
  try {
    const a = engine.status().generationId!;
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'GPU'));
    const b = engine.status().generationId!;
    assert.notEqual(a, b);

    (fsPromises as { unlink: typeof realUnlink }).unlink = async (path) => {
      if (String(path) === join(store.dir, 'gen-' + a + '.json')) {
        injected = true;
        gcEntered();
        await gcGate;
        throw Object.assign(new Error('synthetic GC EACCES'), { code: 'EACCES' });
      }
      return realUnlink(path);
    };
    await changeSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'NPU'));
    await enteredGc;
    // The durable and observable generation already switched BEFORE awaited GC.
    const c = await readGenerationPointer(store, 'CURRENT');
    assert.notEqual(c, b);
    assert.equal(engine.status().generationId, c);
    assert.equal(engine.status().error, 'COMMIT_FINALIZING');
    const duringGc = await engine.search(search('NPU'));
    assert.equal(duringGc.status, 'degraded');
    assert.equal(duringGc.indexGenerationId, c);
    assert.ok(duringGc.hits.length > 0);
    assert.ok(duringGc.hits.every((hit) => hit.indexGenerationId === c));
    assert.equal(engine.cancel(), false);
    assert.equal(engine.status().error, 'CANCEL_DEFERRED');
    releaseGc();
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(engine.status().generationId, c);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_GC_FAILED');
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'CANCEL_DEFERRED');
    const durable = await loadPersistedGeneration(store, reader);
    assert.equal(durable.generation?.generationId, c);
    assert.equal((await engine.search(search('NPU'))).hits.length, 1);
    assert.equal((await readFile(join(root, 'boreal.md'), 'utf8')).includes('NPU'), true);

    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().generationId, c);
    assert.equal((await restart.search(search('NPU'))).hits.length, 1);
    await restart.close();
    restart = null;

    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'TPU'));
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal((await engine.search(search('TPU'))).hits.length, 1);
    const gens = (await fsPromises.readdir(store.dir)).filter((f) =>
      /^gen-[0-9a-f]{64}\.json$/.test(f),
    );
    assert.equal(gens.length, 2); // CURRENT plus valid PREVIOUS, no orphan leak.
    const clean = await loadPersistedGeneration(store, reader);
    assert.equal(clean.generation?.generationId, engine.status().generationId);
  } finally {
    releaseGc();
    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    await restart?.close();
    await cleanup();
  }
});

test('B3: unload during post-publication GC keeps durable CURRENT and permits a clean reload', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realUnlink = fsPromises.unlink;
  const { entered: started, enter: entered, held: gate, release: releaseGc } = asynchronousGate();
  let restart: StandaloneEngine | null = null;
  try {
    const a = engine.status().generationId!;
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'GPU'));
    (fsPromises as { unlink: typeof realUnlink }).unlink = async (path) => {
      if (String(path) === join(store.dir, 'gen-' + a + '.json')) {
        entered();
        await gate;
      }
      return realUnlink(path);
    };
    await changeSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'NPU'));
    await started;
    const c = await readGenerationPointer(store, 'CURRENT');
    assert.equal(engine.status().generationId, c);
    const closing = engine.close();
    releaseGc();
    await closing;
    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    const disk = await loadPersistedGeneration(store, reader);
    assert.equal(disk.generation?.generationId, c);
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().generationId, c);
    assert.equal((await restart.search(search('NPU'))).hits.length, 1);
    assert.equal((await readFile(join(root, 'boreal.md'), 'utf8')).includes('NPU'), true);
  } finally {
    releaseGc();
    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    await restart?.close();
    await cleanup();
  }
});

test('B3: CURRENT rename success with directory fsync failure reports uncertainty and keeps same generation', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realRename = fsPromises.rename;
  const realOpen = fsPromises.open;
  let renamedCurrent = false,
    injected = false;
  let restart: StandaloneEngine | null = null;
  try {
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'GPU'));
    const b = engine.status().generationId!;
    const current = join(store.dir, 'CURRENT');
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      await realRename(src, dst);
      if (String(dst) === current) renamedCurrent = true;
    };
    (fsPromises as { open: typeof realOpen }).open = async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (renamedCurrent && String(path) === store.dir && !injected) {
        injected = true;
        return new Proxy(handle, {
          get(target, prop) {
            if (prop === 'sync')
              return async () => {
                throw Object.assign(new Error('synthetic directory fsync EIO'), { code: 'EIO' });
              };
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      return handle;
    };
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'NPU'));
    assert.equal(injected, true);
    const c = JSON.parse(await readFile(current, 'utf8')).generationId as string;
    assert.notEqual(c, b);
    assert.equal(engine.status().generationId, c);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal((await engine.search(search('NPU'))).hits.length, 1);

    (fsPromises as { open: typeof realOpen }).open = realOpen;
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().generationId, c);
    assert.equal((await restart.search(search('NPU'))).hits.length, 1);
    const previous = JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8'));
    assert.equal(previous.generationId, b);
    await restart.close();
    restart = null;

    // Reconciliation can clear the uncertainty after a new durable publication.
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'TPU'));
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('TPU'))).hits.length, 1);
  } finally {
    (fsPromises as { open: typeof realOpen }).open = realOpen;
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await restart?.close();
    await cleanup();
  }
});

test('B3: CURRENT rename rejection before publication preserves prior generation and recovers on retry', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realRename = fsPromises.rename;
  const before = engine.status().generationId!;
  let injected = false;
  try {
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        throw Object.assign(new Error('synthetic rename EACCES'), { code: 'EACCES' });
      }
      return realRename(src, dst);
    };
    await publishSource(root, engine, 'boreal.md', FIXTURE.replace('SSD', 'GPU'));
    assert.equal(injected, true);
    assert.equal(engine.status().generationId, before);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'IO_FAILURE');
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal((await loadPersistedGeneration(store, reader)).generation?.generationId, before);
    assert.equal((await engine.search(search('SSD'))).hits.length, 0); // Source freshness suppresses stale bytes.

    (fsPromises as { rename: typeof realRename }).rename = realRename;
    engine.rebuild();
    await engine.whenIdle();
    await assertReadyPersistedHit(engine, store, reader, 'GPU');
  } finally {
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await cleanup();
  }
});
