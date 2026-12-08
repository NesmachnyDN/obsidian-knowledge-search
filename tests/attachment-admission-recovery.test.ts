import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { StandaloneError } from '../plugin/src/standalone/contracts';
import { SOURCE_FULL_AUDIT_INTERVAL_MS } from '../plugin/src/standalone/shared';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
} from '../plugin/src/standalone/hard-search-scope';
import type { AttachmentPort } from '../plugin/src/standalone/attachment-port';
import { fixture, nativeTextEngine } from './helpers/segmented-fixture';
import { asynchronousGate, changeSource, search } from './helpers/standalone-fixture';

async function deferredEngine(parent: string) {
  const f = await nativeTextEngine(parent, ['original needle'], async () => {}, true);
  f.paths.push('unrelated.md');
  await writeFile(join(f.vault, 'unrelated.md'), 'unrelated content');
  await f.engine.start();
  await f.engine.whenIdle();
  const original = f.engine.status().generationId;
  await f.engine.close();
  let admitted = false;
  let extracts = 0;
  const engine = await f.open({
    projectionCompatibility: async () => {
      if (!admitted) throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
      return () => true;
    },
    parse: async (...args: Parameters<AttachmentPort['parse']>) => {
      extracts++;
      return f.defaultPort.parse(...args);
    },
  });
  await engine.start();
  await engine.whenIdle();
  assert.equal(engine.status().generationId, original);
  assert.equal(engine.status().error, 'ATTACHMENT_UNAVAILABLE');
  assert.equal(engine.status().attachmentCoverage?.txt.unavailable, 1);
  assert.equal((await engine.search(search('original needle'))).hits.length, 0);
  const read = f.reader.read.bind(f.reader);
  const reads: string[] = [];
  f.reader.read = async (path) => {
    reads.push(path);
    return read(path);
  };
  return {
    ...f,
    engine,
    original,
    reads,
    admit: () => {
      admitted = true;
    },
    extracts: () => extracts,
  };
}

for (const scenario of ['changed', 'unchanged', 'deleted', 'excluded'] as const) {
  test(`incremental runtime recovery reauthenticates native originals: ${scenario}`, async () => {
    await fixture(async (parent) => {
      const f = await deferredEngine(parent);
      try {
        if (scenario === 'changed') await writeFile(join(f.vault, 'a.txt'), 'replacement evidence');
        if (scenario === 'deleted') await unlink(join(f.vault, 'a.txt'));
        const removed = scenario === 'deleted' || scenario === 'excluded';
        // The source owner's current admitted catalog omits deleted or excluded paths.
        if (removed) f.paths.splice(f.paths.indexOf('a.txt'), 1);
        f.admit();
        await changeSource(f.vault, f.engine, 'card.md', 'changed card');
        await f.engine.whenIdle();
        assert.equal(f.engine.status().status, 'ready');
        assert.equal(f.engine.status().attachmentCoverage?.txt.ok, removed ? 0 : 1);
        assert.equal(f.engine.status().attachmentCoverage?.txt.unavailable, 0);
        assert.equal(f.extracts(), scenario === 'changed' ? 1 : 0);
        assert.equal(f.reads.includes('a.txt'), !removed);
        if (scenario === 'unchanged')
          assert.equal(f.reads.filter((path) => path === 'a.txt').length, 1);
        assert.equal(f.reads.includes('unrelated.md'), false);
        const old = await f.engine.search(search('original needle'));
        assert.equal(
          old.hits.some((hit) => hit.sourceId === 'a.txt'),
          scenario === 'unchanged',
        );
        const fresh = await f.engine.search(search('replacement evidence'));
        assert.equal(
          fresh.hits.some((hit) => hit.sourceId === 'a.txt'),
          scenario === 'changed',
        );
        f.reads.length = 0;
        await changeSource(f.vault, f.engine, 'card.md', 'another card');
        await f.engine.whenIdle();
        assert.equal(f.reads.includes('a.txt'), false);
        assert.equal(f.reads.includes('unrelated.md'), false);
        assert.equal(f.extracts(), scenario === 'changed' ? 1 : 0);
      } finally {
        await f.engine.close();
        f.abort.abort();
      }
    });
  });
}

async function assertExcludedAfterRetirement(f: Awaited<ReturnType<typeof deferredEngine>>) {
  const scope = captureHardSearchScope({
    version: HARD_SEARCH_SCOPE_VERSION,
    excludedFolders: [],
    excludedFiles: ['a.txt'],
  });
  const lease = new AbortController();
  const provider = await BoundedVaultReader.openWithScope(
    f.vault,
    () => f.paths,
    {
      ...scope,
      current: () => !lease.signal.aborted,
      retirementSignal: lease.signal,
    },
    true,
  );
  const read = provider.read.bind(provider);
  provider.read = async (path) => {
    assert.notEqual(path, 'a.txt');
    return read(path);
  };
  const engine = await f.open({}, provider);
  try {
    await engine.start();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(engine.status().attachmentCoverage?.txt.ok, 0);
    assert.equal(engine.status().attachmentCoverage?.txt.unavailable, 0);
    assert.equal((await engine.search(search('replacement evidence'))).hits.length, 0);
    assert.equal(await readFile(join(f.vault, 'a.txt'), 'utf8'), 'replacement evidence');
  } finally {
    await engine.close();
    lease.abort();
  }
}

for (const stop of ['cancel', 'scope retirement'] as const) {
  test(`${stop} during the recovery byte audit cannot publish admitted coverage`, async () => {
    await fixture(async (parent) => {
      const f = await deferredEngine(parent);
      const gate = asynchronousGate();
      let closed = false;
      const read = f.reader.read.bind(f.reader);
      f.reader.read = async (path) => {
        if (path === 'a.txt') {
          gate.enter();
          await gate.held;
        }
        return read(path);
      };
      try {
        await writeFile(join(f.vault, 'a.txt'), 'replacement evidence');
        f.admit();
        await changeSource(f.vault, f.engine, 'card.md', 'changed card');
        const entered = await Promise.race([
          gate.entered.then(() => true),
          f.engine.whenIdle().then(() => false),
        ]);
        assert.equal(entered, true);
        if (stop === 'cancel') assert.equal(f.engine.cancel(), true);
        else f.abort.abort();
        gate.release();
        await f.engine.whenIdle();
        assert.equal(f.extracts(), 0);
        if (stop === 'scope retirement') {
          assert.equal(f.engine.status().error, 'SEARCH_SCOPE_INVALID');
          assert.equal(f.engine.status().generationId, null);
          await f.engine.close();
          closed = true;
          await assertExcludedAfterRetirement(f);
          return;
        }
        assert.equal(f.engine.status().generationId, f.original);
        assert.equal(f.engine.status().error, 'CANCELLED');
        assert.equal(f.engine.status().attachmentCoverage?.txt.unavailable, 1);
        f.engine.resume();
        await f.engine.whenIdle();
        assert.equal(f.engine.status().status, 'ready');
        assert.equal(f.extracts(), 1);
        assert.equal(
          (await f.engine.search(search('replacement evidence'))).hits[0]?.sourceId,
          'a.txt',
        );
      } finally {
        gate.release();
        if (!closed) await f.engine.close();
        f.abort.abort();
      }
    });
  });
}

test('admitted identity keeps compatible projections searchable during heavy refusal', async () => {
  await fixture(async (parent) => {
    const f = await nativeTextEngine(parent, ['stabletoken'], async () => {}, true);
    f.paths.push('b.txt');
    await writeFile(join(f.vault, 'b.txt'), 'obsoletetoken');
    await f.engine.start();
    await f.engine.whenIdle();
    await f.engine.close();
    let heavy = false;
    let now = Date.now();
    const calls: string[] = [];
    const engine = await f.open(
      {
        parse: async (...args: Parameters<AttachmentPort['parse']>) => {
          calls.push(args[0]);
          if (!heavy) throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
          return f.defaultPort.parse(...args);
        },
      },
      f.reader,
      () => now,
    );
    try {
      await writeFile(join(f.vault, 'b.txt'), 'updatedtoken');
      f.paths.push('new.txt');
      await writeFile(join(f.vault, 'new.txt'), 'freshtoken');
      await writeFile(join(f.vault, 'card.md'), 'markdowntoken');
      await engine.start();
      await engine.whenIdle();
      assert.equal(engine.status().attachmentCoverage?.txt.ok, 1);
      assert.equal(engine.status().attachmentCoverage?.txt.unavailable, 2);
      assert.equal((await engine.search(search('stabletoken'))).hits[0]?.sourceId, 'a.txt');
      assert.equal((await engine.search(search('obsoletetoken'))).hits.length, 0);
      assert.equal((await engine.search(search('freshtoken'))).hits.length, 0);
      assert.equal((await engine.search(search('markdowntoken'))).hits[0]?.sourceId, 'card.md');
      assert.equal(calls.includes('a.txt'), false);
      heavy = true;
      calls.length = 0;
      now += SOURCE_FULL_AUDIT_INTERVAL_MS + 1;
      await engine.search(search('stabletoken'));
      await engine.whenIdle();
      assert.equal(engine.status().attachmentCoverage?.txt.ok, 3);
      assert.equal(engine.status().attachmentCoverage?.txt.unavailable, 0);
      assert.deepEqual(calls.sort(), ['b.txt', 'new.txt']);
      assert.equal((await engine.search(search('updatedtoken'))).hits[0]?.sourceId, 'b.txt');
      assert.equal((await engine.search(search('freshtoken'))).hits[0]?.sourceId, 'new.txt');
    } finally {
      await engine.close();
      f.abort.abort();
    }
  });
});
