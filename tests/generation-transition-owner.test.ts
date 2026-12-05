import assert from 'node:assert/strict';
import test from 'node:test';
import { GenerationTransitionOwner } from '../plugin/src/search/generation-transition-owner';

test('GC-01(e) transition owner rejects reentry before replacement side effects', () => {
  const transitions = new GenerationTransitionOwner();
  const first = transitions.claim({}, 'generation', {});

  assert.throws(() => transitions.claim({}, 'reranking', {}), { code: 'BUSY' });
  assert.equal(transitions.current(), first);
});

test('GC-01(e) transition owner ignores stale settlement when an owner object is reused', () => {
  const transitions = new GenerationTransitionOwner();
  const credentialOwner = {};
  const first = transitions.claim(credentialOwner, 'generation', {});

  assert.equal(transitions.release(first), true);
  const successor = transitions.claim(credentialOwner, 'generation', {});
  assert.equal(transitions.release(first), false);
  assert.equal(transitions.current(), successor);
  assert.equal(transitions.cut('reranking'), undefined);
  assert.equal(transitions.current(), successor);
  assert.equal(transitions.cut('generation'), successor);
});

test('GC-01(e) transition owner closes only its exact view and preserves reentrant cancellation order', () => {
  const transitions = new GenerationTransitionOwner();
  const first = transitions.createView(false);
  const second = transitions.createView(false);
  const calls: string[] = [];
  let rerankingOwner = first;
  const port = {
    owns: (role: 'generation' | 'reranking', owner: object) =>
      role === 'generation' ? owner === first : owner === rerankingOwner,
    cancel: (role: 'generation' | 'reranking') => {
      calls.push(role);
      assert.equal(transitions.viewCurrent(first, false), false);
      rerankingOwner = second;
      transitions.closeView(first, port);
    },
  };

  assert.equal(transitions.viewCurrent(transitions.view(), false), true);
  assert.equal(transitions.viewCurrent(new GenerationTransitionOwner().view(), false), false);
  assert.equal(transitions.viewCurrent(first, true), false);
  assert.throws(() => transitions.createView(true), { code: 'NOT_READY' });
  transitions.closeView({}, port);
  transitions.closeView(first, port);
  transitions.closeView(first, port);

  assert.deepEqual(calls, ['generation']);
  assert.equal(transitions.viewCurrent(first, false), false);
  assert.equal(transitions.viewCurrent(second, false), true);
  transitions.closeView(second, port);
  assert.deepEqual(calls, ['generation', 'reranking']);
  assert.equal(transitions.viewCurrent(second, false), false);
});

test('GC-01(e) transition owner unwinds synchronous admission before a promise settles', async () => {
  const transitions = new GenerationTransitionOwner();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });

  const result = transitions.duringAdmission(() => {
    assert.equal(transitions.admissionActive(), true);
    return pending;
  });
  assert.equal(transitions.admissionActive(), false);
  assert.throws(
    () =>
      transitions.duringAdmission(() => {
        assert.equal(transitions.admissionActive(), true);
        transitions.duringAdmission(() => {
          throw Error('fixture');
        });
      }),
    /fixture/,
  );
  assert.equal(transitions.admissionActive(), false);
  release();
  await result;
});
