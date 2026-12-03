import assert from 'node:assert/strict';
import test from 'node:test';
import { OptionalPolicyOperationOwner } from '../plugin/src/search/optional-policy-operation-owner';

test('policy preparation keeps exact deadline and rejects stale binding or release', () => {
  const owner = new OptionalPolicyOperationOwner<{ id: string }, object>();
  const first = owner.claimPreparation('reranking');
  const pending = { id: 'synthetic-preview' };
  const context = { signal: first.abort.signal, deadlineUnixMs: 100 };
  owner.bindPreparation(first, pending, context);
  assert.equal(owner.currentPreparation(), first);
  assert.equal(first.pending, pending);
  assert.equal(first.context, context);
  assert.throws(() => owner.claimPreparation('generation'), { code: 'BUSY' });
  assert.equal(owner.releasePreparation(first), true);
  const successor = owner.claimPreparation('generation');
  assert.throws(() => owner.bindPreparation(first, pending), { code: 'CANCELLED' });
  assert.equal(owner.releasePreparation(first), false);
  assert.equal(owner.currentPreparation(), successor);
});

test('local policy preview release leaves a different exact preparation and successor intact', () => {
  const owner = new OptionalPolicyOperationOwner<object, object>();
  const policy = owner.claimPreparation('generation');
  const first = {},
    successor = {};
  assert.equal(owner.claimLocalPreview(first), true);
  assert.equal(owner.claimLocalPreview(successor), false);
  assert.equal(owner.releaseLocalPreview(first), true);
  assert.equal(owner.claimLocalPreview(successor), true);
  assert.equal(owner.releaseLocalPreview(first), false);
  assert.equal(owner.currentLocalPreview(), successor);
  assert.equal(owner.currentPreparation(), policy);
});
