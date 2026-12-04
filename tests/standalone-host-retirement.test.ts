import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackReloadDrain } from '../plugin/src/reload-barrier';
import { stopNativeStandalone } from '../plugin/src/search/standalone-host-retirement';
import { StandaloneHostLifecycleOwner } from '../plugin/src/standalone/host-lifecycle-owner';
import {
  captureHardSearchScope,
  defaultHardSearchScope,
} from '../plugin/src/standalone/hard-search-scope';

function held() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test('GC-02: native retirement publishes exact barriers before effects and holds them through physical settlement', async () => {
  const root = 'synthetic-root';
  const path = '/synthetic-vault';
  const rootBarriers = new Map<string, Promise<void>>();
  const pathBarriers = new Map<string, Promise<void>>();
  const engineDrain = held();
  const startupDrain = held();
  const readerDrain = held();
  const nativeDrain = held();
  const successorDrain = held();
  const optionalDrain = held();
  const events: string[] = [];
  const scope = {
    ...captureHardSearchScope(defaultHardSearchScope()),
    current: () => false,
  };
  const engine = {
    close: () => {
      events.push('engine');
      return engineDrain.promise;
    },
  };
  const reader = {
    rootId: root,
    hardSearchScope: scope,
    drainRetired: () => {
      events.push('reader');
      return readerDrain.promise;
    },
  };
  const navigator = {
    dispose: () => {
      events.push('navigator');
    },
    drainDisposed: async () => {},
  };
  const exclusions = {
    rootPath: path,
    dispose: () => {
      events.push('lease');
      assert.equal(owner.standalone, undefined);
      assert.equal(owner.sourceReader, undefined);
      assert.ok(rootBarriers.get(root));
      assert.ok(pathBarriers.get(path));
    },
  };
  const owner = new StandaloneHostLifecycleOwner<
    typeof engine,
    typeof reader,
    typeof navigator,
    typeof exclusions
  >();
  const startup = owner.initialize(
    () => startupDrain.promise,
    () => true,
  );
  owner.installExclusions(exclusions);
  owner.adopt(engine, reader, () => navigator);
  const close = stopNativeStandalone(true, false, {
    owner,
    rootBarriers,
    pathBarriers,
    controller: {
      invalidateSource: () => {
        events.push('invalidate');
      },
      detach: () => {
        events.push('detach');
      },
      drainSourceRetirement: () => {
        events.push('native-drain');
        return nativeDrain.promise;
      },
    },
    reserveLifecycle: () => ({
      start: () => {
        events.push('lifecycle');
      },
      drain: Promise.resolve(),
    }),
    reserveDense: () => ({
      start: () => {
        events.push('dense');
      },
      drain: optionalDrain.promise,
    }),
    invalidatePreview: () => {
      events.push('preview');
    },
  });
  const firstPath = pathBarriers.get(path);
  const firstRoot = rootBarriers.get(root);
  assert.ok(firstPath && firstRoot);
  const successor = trackReloadDrain(pathBarriers, path, successorDrain.promise);
  try {
    assert.deepEqual(events, [
      'lease',
      'invalidate',
      'detach',
      'preview',
      'navigator',
      'dense',
      'engine',
      'reader',
      'lifecycle',
    ]);
    let settled = false;
    void close.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    engineDrain.release();
    readerDrain.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    assert.equal(events.includes('native-drain'), false);
    startupDrain.release();
    await startup;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(events.at(-1), 'native-drain');
    assert.equal(settled, false);
    assert.equal(rootBarriers.get(root), firstRoot);
    nativeDrain.release();
    await close;
    await firstPath;
    assert.equal(rootBarriers.has(root), false);
    assert.equal(pathBarriers.get(path), successor);
    successorDrain.release();
    await successor;
    assert.equal(pathBarriers.has(path), false);
  } finally {
    engineDrain.release();
    readerDrain.release();
    startupDrain.release();
    nativeDrain.release();
    successorDrain.release();
    optionalDrain.release();
    await Promise.allSettled([close, startup, successor]);
  }
});
