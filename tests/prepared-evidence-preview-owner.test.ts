import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PreparedEvidencePreviewOwner } from '../plugin/src/search/prepared-evidence-preview-owner';

test('GC-01(e) prepared preview ownership requires exact retirement before replacement', () => {
  const owner = new PreparedEvidencePreviewOwner<object>();
  const generation = {};
  const replacement = {};
  const reranking = {};

  assert.equal(owner.claim('generation', generation), true);
  assert.equal(owner.claim('generation', replacement), false);
  assert.equal(owner.current('generation'), generation);
  assert.equal(owner.retire('generation', replacement), undefined);
  assert.equal(owner.current('generation'), generation);
  assert.equal(owner.retire('generation', generation), generation);
  assert.equal(owner.claim('generation', replacement), true);
  assert.equal(owner.claim('reranking', reranking), true);
  assert.deepEqual(owner.snapshot(), { generation: replacement, reranking });
  assert.equal(Object.isFrozen(owner.snapshot()), true);
});
