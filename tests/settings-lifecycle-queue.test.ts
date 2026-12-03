import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SettingsLifecycleQueue } from '../plugin/src/search/settings-lifecycle-queue';
import { defaultSettings } from '../plugin/src/search/settings';

test('failed ordinary settings transaction settles the queue for its successor', async () => {
  const queue = new SettingsLifecycleQueue();
  const events: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const settings = queue.enqueue(async () => {
    events.push('settings-start');
    await blocked;
    events.push('settings-fail');
    throw new Error('synthetic persistence failure');
  });
  const handoff = queue.enqueue(() => {
    events.push('native-handoff');
  });

  await Promise.resolve();
  assert.deepEqual(events, ['settings-start']);
  release();
  await assert.rejects(settings, /synthetic persistence failure/);
  await handoff;
  await queue.settled;
  assert.deepEqual(events, ['settings-start', 'settings-fail', 'native-handoff']);
});

test('native failure reporter owns the tail and its throw rejects the next task', async () => {
  const queue = new SettingsLifecycleQueue();
  const events: string[] = [];
  const native = queue.enqueue(
    () => {
      events.push('native');
      throw new Error('native failure');
    },
    () => {
      events.push('report');
      throw new Error('report failure');
    },
  );
  await assert.rejects(native, /native failure/);
  await assert.rejects(queue.settled, /report failure/);
  const successor = queue.enqueue(() => {
    events.push('successor');
  });
  await assert.rejects(successor, /report failure/);
  await queue.settled;
  assert.deepEqual(events, ['native', 'report']);
});

test('interruption preserves the original runtime snapshot until reconciliation', () => {
  const queue = new SettingsLifecycleQueue();
  const before = defaultSettings();
  const after = { ...defaultSettings(), enabled: false };
  assert.equal(queue.recovering, false);
  assert.equal(queue.repairing, false);
  assert.equal(queue.runtimeApplicationPending, false);
  assert.strictEqual(queue.reserveRuntimeBase(before), before);
  assert.strictEqual(queue.reserveRuntimeBase(after), before);
  assert.strictEqual(queue.runtimeBase(), before);
  assert.equal(queue.recovering, true);
  assert.equal(queue.repairing, false);
  queue.markRuntimeApplicationInterrupted();
  assert.equal(queue.repairing, true);
  queue.completeRuntimeApplication();
  assert.equal(queue.recovering, false);
  assert.equal(queue.repairing, false);
  assert.equal(queue.runtimeApplicationPending, false);
});
