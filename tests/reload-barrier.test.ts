import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishDrain, reloadBarrierMap, trackReloadDrain } from '../plugin/src/reload-barrier';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test('reload registry preserves the exact preexisting global map and separate owner domains', () => {
  const name = 'oks.synthetic.reload-barrier.test';
  const other = name + '.other';
  const key = Symbol.for(name);
  const registry = globalThis as typeof globalThis & Record<symbol, unknown>;
  const map = new Map<string, Promise<void>>();
  registry[key] = map;
  try {
    assert.equal(reloadBarrierMap(name), map);
    assert.equal(reloadBarrierMap(name), reloadBarrierMap(name));
    assert.notEqual(reloadBarrierMap(other), map);
  } finally {
    delete registry[key];
    delete registry[Symbol.for(other)];
  }
});

test('synchronous drain registration preserves identity and waits for both old and new work', async () => {
  const map = new Map<string, Promise<void>>();
  const first = deferred();
  const second = deferred();
  assert.equal(trackReloadDrain(map, 'root', first.promise), first.promise);
  const combined = trackReloadDrain(map, 'root', second.promise);
  assert.equal(map.get('root'), combined);
  first.resolve();
  await first.promise;
  assert.equal(map.get('root'), combined);
  second.resolve();
  await combined;
  assert.equal(map.has('root'), false);
});

test('failed drain is retained even after a later successful shutdown', async () => {
  const map = new Map<string, Promise<void>>();
  const error = new Error('synthetic shutdown failure');
  const failed = publishDrain(map, 'root', Promise.reject(error));
  await assert.rejects(failed, error);
  const replacement = trackReloadDrain(map, 'root', Promise.resolve());
  await assert.rejects(replacement, error);
  assert.equal(map.get('root'), replacement);
});
