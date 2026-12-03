import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StandaloneHostLifecycleOwner } from '../plugin/src/standalone/host-lifecycle-owner';

type Navigator = { dispose(): void; drainDisposed(): Promise<void> };

test('shares one startup and captures its revision', async () => {
  const owner = new StandaloneHostLifecycleOwner<object, object, Navigator, object>();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started: number[] = [];
  const start = async (revision: number): Promise<void> => {
    started.push(revision);
    await blocked;
  };

  assert.equal(owner.invalidate(), 1);
  const first = owner.initialize(start, () => true);
  assert.strictEqual(
    owner.initialize(start, () => true),
    first,
  );
  assert.deepEqual(started, [1]);
  release();
  await first;
  assert.equal(owner.initializing, undefined);
});

test('reserves and discards a navigator returned after reentrant retirement', () => {
  const owner = new StandaloneHostLifecycleOwner<object, object, Navigator, object>();
  const engine = {};
  const reader = {};
  let discarded = false;
  const navigator: Navigator = {
    dispose() {
      discarded = true;
    },
    drainDisposed: async () => {},
  };
  const exclusions = {};

  owner.installExclusions(exclusions);
  let retiring: ReturnType<typeof owner.reserveRetirement> | undefined;
  const published = owner.adopt(engine, reader, () => {
    retiring = owner.reserveRetirement();
    return navigator;
  });

  assert.strictEqual(retiring?.engine, engine);
  assert.strictEqual(retiring?.reader, reader);
  assert.strictEqual(retiring?.exclusions, exclusions);
  assert.equal(published, undefined);
  assert.equal(discarded, true);
  assert.equal(owner.standalone, undefined);
  assert.equal(owner.sourceNavigator, undefined);
  assert.equal(owner.sourceReader, undefined);
  assert.equal(owner.nativeExclusions, undefined);
});

test('keeps an adopted pair available for retirement when the factory throws', () => {
  const owner = new StandaloneHostLifecycleOwner<object, object, Navigator, object>();
  const engine = {};
  const reader = {};

  assert.throws(() =>
    owner.adopt(engine, reader, () => {
      throw new Error('synthetic navigator factory failure');
    }),
  );
  const retiring = owner.reserveRetirement();

  assert.strictEqual(retiring.engine, engine);
  assert.strictEqual(retiring.reader, reader);
  assert.equal(owner.standalone, undefined);
  assert.equal(owner.sourceReader, undefined);
});

test('composition effects stay in the same turn and a retired pair never starts', () => {
  const owner = new StandaloneHostLifecycleOwner<object, object, Navigator, object>();
  const engine = {},
    reader = {};
  const nav = { dispose() {}, drainDisposed: async () => {} };
  const phases: string[] = [];
  const attempt = owner.startAdopted(
    engine,
    reader,
    () => nav,
    () => owner.standalone === engine,
    [
      () => {
        phases.push('dense');
      },
      () => {
        phases.push('search');
        owner.reserveRetirement();
      },
    ],
    async () => {
      phases.push('start');
    },
  );
  assert.equal(attempt, undefined);
  assert.deepEqual(phases, ['dense', 'search']);
});
