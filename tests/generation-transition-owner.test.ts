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
