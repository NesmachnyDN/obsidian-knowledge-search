import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeGeneration } from '../plugin/src/standalone/contracts';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import * as fixture from './helpers/standalone-fixture';
const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');

test('corrupt CURRENT falls back to previous full generation and suppresses superseded hits', async () => {
  const { root, engine, reader, store, cleanup } = await fixture.setup();
  try {
    const old = engine.status().generationId;
    await fixture.publishSource(root, engine, 'boreal.md', fixture.FIXTURE.replace('SSD', 'GPU'));
    const newer = engine.status().generationId;
    assert.notEqual(old, newer);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt');
    const recovered = await fixture.loadPersistedGeneration(store, reader);
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, old);
    const oldEngine = fixture.newEngine(
      reader,
      await GenerationStore.open(store.dir, reader.rootId),
    );
    await oldEngine.start();
    // Current authoritative source no longer matches the old recovered snapshot.
    assert.equal((await oldEngine.search(fixture.search('SSD'))).hits.length, 0);
    await oldEngine.whenIdle();
    await oldEngine.close();
  } finally {
    await cleanup();
  }
});
test('B2: two consecutive corrupt CURRENT events preserve the recovered PREVIOUS generation', async () => {
  const { reader, store, cleanup } = await fixture.setup();
  try {
    const a = (await store.load()).generation!;
    const b = makeGeneration(reader.rootId, [
      parseMarkdown('b.md', Buffer.from('# B\nREQ-B-2'), reader.rootId),
    ]);
    const c = makeGeneration(reader.rootId, [
      parseMarkdown('c.md', Buffer.from('# C\nREQ-C-3'), reader.rootId),
    ]);
    await store.commit(b);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt-1');
    const afterFirstCrash = await GenerationStore.open(store.dir, reader.rootId);
    const recovered = await afterFirstCrash.load();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, a.generationId);
    await afterFirstCrash.commit(c);
    const savedPrevious = JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8'));
    assert.equal(savedPrevious.generationId, a.generationId);
    assert.equal(
      (await readFile(join(store.dir, 'gen-' + a.generationId + '.json'))).length > 0,
      true,
    );
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt-2');
    const afterSecondCrash = await fixture.loadPersistedGeneration(store, reader);
    assert.equal(afterSecondCrash.recovered, true);
    assert.equal(afterSecondCrash.generation?.generationId, a.generationId);
    assert.equal(afterSecondCrash.error, 'INDEX_CORRUPT');
  } finally {
    await cleanup();
  }
});

test('B2: startup reconciliation repairs corrupt CURRENT even with unchanged source versions', async () => {
  const { root, reader, store, engine, cleanup } = await fixture.setup();
  let restart: StandaloneEngine | undefined;
  try {
    const original = (await store.load()).generation!;
    await fixture.publishSource(root, engine, 'boreal.md', fixture.FIXTURE.replace('SSD', 'GPU'));
    await writeFile(join(root, 'boreal.md'), fixture.FIXTURE);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt');
    restart = fixture.newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().status, 'ready');
    assert.equal(restart.status().generationId, original.generationId);
    const verified = await fixture.loadPersistedGeneration(store, reader);
    assert.equal(verified.recovered, false);
    assert.equal(verified.error, null);
    assert.equal(verified.generation?.generationId, original.generationId);
    assert.equal((await restart.search(fixture.search('SSD'))).hits.length, 1);
  } finally {
    await restart?.close();
    await cleanup();
  }
});
test('B5: actual CURRENT rename followed by EIO authenticates B, preserves PREVIOUS and permits next commit', async () => {
  const { root, engine, reader, store, cleanup } = await fixture.setup();
  const actualRename = fsPromises.rename;
  const a = engine.status().generationId!;
  let injected = false;
  let publication: string | null = null;
  const actualCommit = store.commit.bind(store);
  store.commit = async (...args) => {
    const outcome = await actualCommit(...args);
    publication = outcome.publication;
    return outcome;
  };
  let restarted: StandaloneEngine | null = null;
  try {
    (fsPromises as { rename: typeof actualRename }).rename = fixture.atRenameOnce(
      actualRename,
      join(store.dir, 'CURRENT'),
      'after',
      async () => {
        injected = true;
        throw Object.assign(new Error('synthetic post-rename EIO'), { code: 'EIO' });
      },
    );
    await fixture.publishSource(root, engine, 'boreal.md', fixture.FIXTURE.replace('SSD', 'GPU'));
    assert.equal(injected, true);
    assert.equal(publication, 'rename-authenticated-after-error');
    const b = await fixture.readGenerationPointer(store, 'CURRENT');
    assert.notEqual(b, a);
    assert.equal(engine.status().generationId, b);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(engine.status().status, 'degraded');
    assert.equal((await engine.search(fixture.search('GPU'))).hits[0]?.indexGenerationId, b);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    assert.equal(
      (await fixture.loadPersistedGeneration(store, reader)).generation?.generationId,
      b,
    );
    fixture.restoreRename(actualRename);
    restarted = fixture.newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    await restarted.whenIdle();
    assert.equal(restarted.status().generationId, b);
    await restarted.close();
    restarted = null;
    await fixture.publishSource(root, engine, 'boreal.md', fixture.FIXTURE.replace('SSD', 'NPU'));
    assert.equal(engine.status().maintenanceWarning, null);
    await fixture.assertReadyPersistedHit(engine, store, reader, 'NPU');
  } finally {
    await fixture.finishRenameTest(actualRename, cleanup, restarted);
  }
});

for (const action of ['cancel', 'unload'] as const) {
  test(`B5: ${action} after filesystem CURRENT rename but before EIO resolution is deferred and restart-safe`, async () => {
    const { root, engine, reader, store, cleanup } = await fixture.setup();
    const actualRename = fsPromises.rename;
    const gate = fixture.asynchronousGate();
    const a = engine.status().generationId!;

    let restart: StandaloneEngine | null = null;
    try {
      (fsPromises as { rename: typeof actualRename }).rename = fixture.atRenameOnce(
        actualRename,
        join(store.dir, 'CURRENT'),
        'after',
        async () => {
          gate.enter();
          await gate.held;
          throw Object.assign(new Error('synthetic uncertain rename EIO'), { code: 'EIO' });
        },
      );
      await fixture.changeSource(root, engine, 'boreal.md', fixture.FIXTURE.replace('SSD', 'GPU'));
      await gate.entered;
      const durableId = await fixture.readGenerationPointer(store, 'CURRENT');
      assert.notEqual(durableId, a);
      let closing: Promise<void> | null = null;
      if (action === 'cancel') assert.equal(engine.cancel(), false);
      else closing = engine.close();
      gate.release();
      if (closing) await closing;
      else await engine.whenIdle();
      assert.equal(engine.status().generationId, durableId);
      assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
      if (action === 'cancel') assert.equal(engine.status().error, 'CANCEL_DEFERRED');
      assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
      fixture.restoreRename(actualRename);
      restart = fixture.newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
      await restart.start();
      await restart.whenIdle();
      assert.equal(restart.status().generationId, durableId);
      assert.equal((await restart.search(fixture.search('GPU'))).hits.length, 1);
    } finally {
      gate.release();
      await fixture.finishRenameTest(actualRename, cleanup, restart);
    }
  });
}

test('B5: unidentifiable CURRENT after ambiguous rename fails closed, PREVIOUS recovers on restart', async () => {
  const { root, engine, reader, store, cleanup } = await fixture.setup();
  const actualRename = fsPromises.rename;
  const a = engine.status().generationId!;
  let injected = false;
  let restart: StandaloneEngine | null = null;
  try {
    (fsPromises as { rename: typeof actualRename }).rename = fixture.atRenameOnce(
      actualRename,
      join(store.dir, 'CURRENT'),
      'after',
      async (destination) => {
        injected = true;
        await writeFile(destination, '{ambiguous-corruption');
        throw Object.assign(new Error('synthetic uncertain outcome'), { code: 'EIO' });
      },
    );
    await fixture.publishSource(root, engine, 'boreal.md', fixture.FIXTURE.replace('SSD', 'GPU'));
    assert.equal(injected, true);
    assert.equal(engine.status().status, 'failed');
    assert.equal(engine.status().generationId, null);
    assert.equal(engine.status().error, 'INDEX_PUBLICATION_UNCERTAIN');
    assert.deepEqual((await engine.search(fixture.search('SSD'))).hits, []);
    await assert.rejects(
      store.commit(makeGeneration(reader.rootId, [])),
      fixture.error('INDEX_PUBLICATION_UNCERTAIN'),
    );
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    fixture.restoreRename(actualRename);
    restart = fixture.newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await fixture.assertRecoveredSearch(restart, a, 'GPU');
  } finally {
    await fixture.finishRenameTest(actualRename, cleanup, restart);
  }
});
test('B8: rejected CURRENT C preserves PREVIOUS=A, and B corruption recovers A', async () => {
  const { root, reader, store, engine, cleanup } = await fixture.setup({
    'a.md': 'REQ-B8-A: original A\n',
  });
  const realRename = fsPromises.rename;
  let restarted: StandaloneEngine | null = null;
  let injected = false;
  try {
    const { a, b } = await fixture.publishRollbackPair(root, engine, 'REQ-B8-B: committed B\n');
    assert.notEqual(b, a);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        throw Object.assign(new Error('rename rejected before filesystem mutation'), {
          code: 'EACCES',
        });
      }
      return realRename(src, dst);
    };
    await fixture.publishSource(root, engine, 'a.md', 'REQ-B8-C: rejected C\n');
    assert.equal(injected, true);
    assert.equal(engine.status().generationId, b);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(await fixture.readGenerationPointer(store, 'CURRENT'), b);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    assert.equal(await fixture.readGenerationPointer(store, 'INFLIGHT_PREVIOUS'), b);
    fixture.restoreRename(realRename);
    await fixture.assertCorruptGenerationRecovery(
      store,
      reader,
      b,
      '{damaged-generation',
      a,
      'INDEX_CORRUPT',
    );
    // The fallback must be usable by a real restarted engine: a stale
    // in-flight pointer to damaged B must not prevent repairing CURRENT=A.
    await writeFile(join(root, 'a.md'), 'REQ-B8-A: original A\n');
    await engine.close();
    restarted = fixture.newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    await restarted.whenIdle();
    assert.equal(restarted.status().status, 'ready');
    assert.equal(restarted.status().generationId, a);
    assert.equal(await fixture.readGenerationPointer(store, 'CURRENT'), a);
    assert.equal((await restarted.search(fixture.search('REQ-B8-A'))).hits.length, 1);
  } finally {
    await fixture.finishRenameTest(realRename, cleanup, restarted);
  }
});

test('B8: malformed stale INFLIGHT pointer cannot destroy authenticated PREVIOUS', async () => {
  const { root, store, engine, cleanup } = await fixture.setup({
    'a.md': 'REQ-B8-OLD: original A\n',
  });
  try {
    await fixture.publishSource(root, engine, 'a.md', 'REQ-B8-MIDDLE: committed B\n');
    const b = engine.status().generationId!;
    const a = await fixture.readGenerationPointer(store, 'PREVIOUS');
    await writeFile(join(store.dir, 'INFLIGHT_PREVIOUS'), '{malformed-inflight');
    await fixture.publishSource(root, engine, 'a.md', 'REQ-B8-NEW: committed C\n');
    assert.equal(engine.status().status, 'ready');
    assert.notEqual(engine.status().generationId, b);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), b);
    assert.notEqual(b, a);
    assert.equal((await engine.search(fixture.search('REQ-B8-NEW'))).hits.length, 1);
  } finally {
    await cleanup();
  }
});

test('B8: cancel before CURRENT rename keeps PREVIOUS=A despite durable in-flight B', async () => {
  const { root, store, engine, cleanup } = await fixture.setup({
    'a.md': 'REQ-B8-A: baseline\n',
  });
  const realRename = fsPromises.rename;
  const gate = fixture.asynchronousGate();

  try {
    const { a, b } = await fixture.publishRollbackPair(root, engine, 'REQ-B8-B: committed\n');
    (fsPromises as { rename: typeof realRename }).rename = fixture.atRenameOnce(
      realRename,
      join(store.dir, 'INFLIGHT_PREVIOUS'),
      'after',
      async () => {
        gate.enter();
        await gate.held;
      },
    );
    await fixture.changeSource(root, engine, 'a.md', 'REQ-B8-C: canceled\n');
    await gate.entered;
    assert.equal(engine.cancel(), true);
    gate.release();
    await engine.whenIdle();
    assert.equal(engine.status().generationId, b);
    assert.equal(await fixture.readGenerationPointer(store, 'CURRENT'), b);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
  } finally {
    gate.release();
    await fixture.finishRenameTest(realRename, cleanup);
  }
});

// Both B8 cases begin with the same interrupted PREVIOUS finalization.
// Their subsequent failure and recovery assertions remain independent.
async function pendingRollbackFixture() {
  const base = await fixture.setup({ 'a.md': 'REQ-B8-A: original\n' });
  const { root, store, engine } = base;
  const realRename = fsPromises.rename;
  const publish = async (body: string, message: string) => {
    const { a, b } = await fixture.publishRollbackPair(root, engine, 'REQ-B8-B: committed\n');
    const injected = fixture.rejectPointer(realRename, store, 'PREVIOUS', message);
    await fixture.publishSource(root, engine, 'a.md', body);
    const c = engine.status().generationId!;
    assert.equal(injected(), true);
    return { a, b, c };
  };
  return { ...base, realRename, publish };
}

test('B8: crash after CURRENT but before PREVIOUS finalization recovers from INFLIGHT_PREVIOUS', async () => {
  const { reader, store, engine, cleanup, realRename, publish } = await pendingRollbackFixture();
  try {
    const { a, b, c } = await publish(
      'REQ-B8-C: committed but rollback update failed\n',
      'PREVIOUS publication EACCES',
    );
    assert.notEqual(c, b);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(await fixture.readGenerationPointer(store, 'CURRENT'), c);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    assert.equal(await fixture.readGenerationPointer(store, 'INFLIGHT_PREVIOUS'), b);
    fixture.restoreRename(realRename);
    await fixture.assertCorruptGenerationRecovery(
      store,
      reader,
      c,
      '{corrupt-current-generation',
      b,
    );
  } finally {
    await fixture.finishRenameTest(realRename, cleanup);
  }
});

test('B8: next failed publication repairs an older pending rollback before replacing in-flight slot', async () => {
  const { reader, store, engine, cleanup, root, realRename, publish } =
    await pendingRollbackFixture();
  try {
    const { a, b, c } = await publish('REQ-B8-C: published\n', 'PREVIOUS finalize EACCES');
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    const injectedCurrent = fixture.rejectPointer(
      realRename,
      store,
      'CURRENT',
      'next CURRENT rename EACCES',
    );
    await fixture.publishSource(root, engine, 'a.md', 'REQ-B8-D: rejected\n');
    assert.equal(injectedCurrent(), true);
    assert.equal(engine.status().generationId, c);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), b);
    assert.equal(await fixture.readGenerationPointer(store, 'INFLIGHT_PREVIOUS'), c);
    fixture.restoreRename(realRename);
    await fixture.assertCorruptGenerationRecovery(store, reader, c, '{corrupted-current', b);
  } finally {
    await fixture.finishRenameTest(realRename, cleanup);
  }
});

test('B8: repairing a corrupted CURRENT from INFLIGHT at unchanged B must retain older A rollback', async () => {
  const original = 'REQ-B8-A: oldest\n';
  const committed = 'REQ-B8-B: published\n';
  const { root, reader, store, engine, cleanup } = await fixture.setup({ 'a.md': original });
  const renameActual = fsPromises.rename;
  let reopened: StandaloneEngine | null = null;
  try {
    const { a, b } = await fixture.publishRollbackPair(root, engine, committed);
    assert.notEqual(a, b);
    (fsPromises as { rename: typeof renameActual }).rename = async (src, dst) => {
      if (String(dst) === join(store.dir, 'CURRENT'))
        throw Object.assign(new Error('synthetic rejected C'), { code: 'EACCES' });
      return renameActual(src, dst);
    };
    await fixture.publishSource(root, engine, 'a.md', 'REQ-B8-C: rejected\n');
    fixture.restoreRename(renameActual);
    await writeFile(join(root, 'a.md'), committed); // B source remains authoritative after rejected C.
    await engine.close();
    await writeFile(join(store.dir, 'CURRENT'), '{broken-pointer');
    reopened = fixture.newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await reopened.start();
    assert.equal(reopened.status().generationId, b);
    await reopened.whenIdle(); // Repair identical B generation pointer; not a logical new fixture.
    assert.equal(reopened.status().status, 'ready');
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    await fixture.assertCorruptGenerationRecovery(store, reader, b, '{damaged-b', a);
  } finally {
    await fixture.finishRenameTest(renameActual, cleanup, reopened);
  }
});

test('B8: corrupt predecessor generation before C must not erase the last valid PREVIOUS=A', async () => {
  const { root, reader, store, engine, cleanup } = await fixture.setup({
    'a.md': 'REQ-OLD-A: original\n',
  });
  try {
    const { a, b } = await fixture.publishRollbackPair(root, engine, 'REQ-NEW-B: version B\n');
    assert.notEqual(a, b);
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    await writeFile(join(store.dir, 'gen-' + b + '.json'), '{damaged-generation');
    await fixture.publishSource(root, engine, 'a.md', 'REQ-NEW-C: version C\n');
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().generationId, b);
    assert.equal(engine.status().error, 'INDEX_CORRUPT');
    assert.equal(await fixture.readGenerationPointer(store, 'PREVIOUS'), a);
    assert.equal(await fixture.readGenerationPointer(store, 'CURRENT'), b);
    const reopened = await fixture.loadPersistedGeneration(store, reader);
    assert.equal(reopened.recovered, true);
    assert.equal(reopened.generation?.generationId, a);
  } finally {
    await cleanup();
  }
});
