import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdvancedConfig } from '../plugin/src/advanced/health';
import { AdvancedHostLifecycle } from '../plugin/src/search/advanced-host-lifecycle';

for (const mode of ['changed', 'unloaded', 'failed'] as const) {
  test('GC-02: exact health startup waits for prior shutdown and denies ' + mode, async () => {
    const key = '/synthetic-vault';
    let resolvePrior!: () => void;
    let rejectPrior!: (reason: Error) => void;
    const prior = new Promise<void>((resolve, reject) => {
      resolvePrior = resolve;
      rejectPrior = reject;
    });
    const barriers = new Map([[key, prior]]);
    let preference: AdvancedConfig = {
      enabled: true,
      profile: 'local-stdio',
      interpreter: '/synthetic/interpreter',
      entry: '/synthetic/entry',
    };
    let unloaded = false;
    let blocked = 0;
    const starts: AdvancedConfig[] = [];
    const lifecycle = new AdvancedHostLifecycle({
      health: {
        start: async (config) => {
          starts.push(config);
          return { profile: config.profile, status: 'ready', error: null, transportOnly: true };
        },
        stop: async () => {},
        blockOnPriorShutdown: () => {
          blocked++;
        },
      },
      barriers,
      adapter: () => ({ getBasePath: () => key }),
      layoutReady: () => true,
      unloaded: () => unloaded,
      preference: () => preference,
    });
    const first = lifecycle.initialize();
    assert.equal(lifecycle.initialize(), first);
    assert.equal(lifecycle.startup, first);
    assert.deepEqual(starts, []);
    if (mode === 'changed') preference = { ...preference, entry: '/synthetic/replacement' };
    if (mode === 'unloaded') unloaded = true;
    if (mode === 'failed') rejectPrior(new Error('synthetic prior close failure'));
    else resolvePrior();
    await first;
    assert.equal(lifecycle.startup, undefined);
    assert.deepEqual(starts, []);
    assert.equal(blocked, mode === 'failed' ? 1 : 0);
    if (mode === 'changed') {
      await lifecycle.initialize();
      assert.deepEqual(starts, [preference]);
    } else {
      await lifecycle.check();
      assert.deepEqual(starts, []);
    }
    if (mode === 'failed') {
      assert.equal(blocked, 2);
      assert.equal(barriers.get(key), prior);
    }
  });
}
