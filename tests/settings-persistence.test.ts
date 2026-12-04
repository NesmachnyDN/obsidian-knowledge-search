import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSettings } from '../plugin/src/search/settings';
import { persistQueuedSettings } from '../plugin/src/search/settings-persistence';

test('GC-02: rejected admitted settings write cannot clear successor barrier or admit unloaded writer', async () => {
  const barriers = new Map<string, Promise<void>>();
  const key = 'synthetic-vault';
  const events: string[] = [];
  let releaseFirst!: () => void;
  let enteredFirst!: () => void;
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const firstEntered = new Promise<void>((resolve) => {
    enteredFirst = resolve;
  });
  const settings = defaultSettings();
  const first = persistQueuedSettings(barriers, key, settings, {
    unloaded: () => false,
    save: async () => {
      events.push('first');
      enteredFirst();
      await firstHeld;
      throw new Error('synthetic committed rejection');
    },
  });
  const failed = assert.rejects(first, /synthetic committed rejection/);
  await firstEntered;
  let unloaded = false;
  const stale = persistQueuedSettings(barriers, key, settings, {
    unloaded: () => unloaded,
    save: async () => {
      events.push('stale');
    },
  });
  unloaded = true;
  let enterNext!: () => void;
  let releaseNext!: () => void;
  const nextEntered = new Promise<void>((resolve) => {
    enterNext = resolve;
  });
  const nextHeld = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const next = persistQueuedSettings(barriers, key, settings, {
    unloaded: () => false,
    save: async () => {
      events.push('next');
      enterNext();
      await nextHeld;
    },
  });
  const exactBarrier = barriers.get(key);
  try {
    assert.ok(exactBarrier);
    releaseFirst();
    await failed;
    await stale;
    await nextEntered;
    assert.deepEqual(events, ['first', 'next']);
    assert.equal(barriers.get(key), exactBarrier);
    releaseNext();
    await next;
    await exactBarrier;
    assert.equal(barriers.has(key), false);
  } finally {
    releaseFirst();
    releaseNext();
    await Promise.allSettled([first, stale, next]);
  }
});
