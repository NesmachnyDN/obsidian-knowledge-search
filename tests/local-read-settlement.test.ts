import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalReadSettlementOwner } from '../plugin/src/standalone/local-read-settlement';
import { asynchronousGate, search, setup } from './helpers/standalone-fixture';

test('logical denial retains the exact physical reservation until its real settlement', async () => {
  const owner = new LocalReadSettlementOwner();
  const physical = asynchronousGate();
  let observedWhileHeld = false;
  let released = 0;
  let settled = 0;
  const logical = owner.settle(
    physical.held,
    Promise.reject(new Error('synthetic denial')),
    () => assert.fail('denied result must not prepare'),
    () => assert.fail('denied result must not observe publication'),
    () => assert.fail('denied result must not confirm'),
    (error) => error,
    () => {
      observedWhileHeld = owner.state().physical === physical.held;
      return true;
    },
    () => {
      assert.equal(owner.state().physical, null);
      released++;
    },
    () => settled++,
  );
  assert.equal(owner.state().logical, logical);
  await assert.rejects(logical, /synthetic denial/);
  assert.equal(owner.state().logical, null);
  assert.equal(owner.state().physical, physical.held);
  assert.equal(owner.busy(), true);
  assert.equal(released, 0);
  const drained = owner.drain();
  physical.release();
  await drained;
  assert.equal(observedWhileHeld, true);
  assert.equal(released, 1);
  assert.equal(settled, 1);
  assert.equal(owner.busy(), false);
});

test('physical completion does not bypass callback-triggered revocation before logical publication', async () => {
  const owner = new LocalReadSettlementOwner();
  const physical = asynchronousGate();
  let live = true;
  let observed = false;
  const logical = owner.settle(
    physical.held,
    Promise.resolve('synthetic evidence'),
    () =>
      queueMicrotask(() => {
        live = false;
      }),
    () => {
      observed = true;
      assert.equal(owner.state().physical, null);
      assert.equal(owner.busy(), true);
    },
    () => {
      if (!live) throw new Error('synthetic revocation');
    },
    (error) => error,
    () => true,
    () => {},
    () => {},
  );
  physical.release();
  await assert.rejects(logical, /synthetic revocation/);
  assert.equal(observed, true);
  assert.equal(owner.busy(), false);
});

test('lexical admission preserves stopped-before-mode denial and clears the pinned generation', async () => {
  const { engine, cleanup } = await setup();
  try {
    const active = await engine.search(search('SSD', { requestedMode: 'dense' }));
    assert.equal(active.error, 'CAPABILITY_UNAVAILABLE');
    assert.ok(active.indexGenerationId);
    await engine.close();
    const stopped = await engine.search(search('SSD', { requestedMode: 'dense' }));
    assert.equal(stopped.error, 'LIFECYCLE_INVALID');
    assert.equal(stopped.indexGenerationId, null);
    assert.deepEqual(stopped.hits, []);
  } finally {
    await cleanup();
  }
});

test('unexpected lexical source failure retains IO_FAILURE and the exact generation identity', async () => {
  const { engine, reader, cleanup } = await setup();
  const list = reader.list.bind(reader);
  try {
    const previous = await engine.search(search('SSD'));
    reader.list = async () => {
      reader.list = list;
      throw new Error('synthetic list failure');
    };
    const failed = await engine.search(search('SSD'));
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'IO_FAILURE');
    assert.equal(failed.indexGenerationId, previous.indexGenerationId);
    assert.deepEqual(failed.hits, []);
    await engine.whenIdle();
  } finally {
    reader.list = list;
    await cleanup();
  }
});
