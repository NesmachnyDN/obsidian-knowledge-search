import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ActiveEvidenceOperationOwner } from '../plugin/src/search/active-evidence-operation-owner';

type Operation = Readonly<{ abort: AbortController }>;

test('active evidence owner ignores late settlement after successor claim', () => {
  const owner = new ActiveEvidenceOperationOwner<Operation>();
  const first = { abort: new AbortController() };
  const successor = { abort: new AbortController() };

  assert.equal(owner.claim('generation', first), true);
  assert.equal(owner.settles('generation', first), true);
  assert.equal(owner.claim('generation', successor), true);
  assert.equal(owner.settles('generation', first), false);
  assert.equal(owner.current('generation'), successor);
});

test('active evidence owner enumerates only exact live abort owners', () => {
  const owner = new ActiveEvidenceOperationOwner<Operation>();
  const generation = { abort: new AbortController() };
  const reranking = { abort: new AbortController() };
  const owners = new Set<AbortController>();

  owner.claim('generation', generation);
  owner.claim('reranking', reranking);
  owner.settles('generation', generation);
  owner.addAbortOwners(owners);

  assert.deepEqual([...owners], [reranking.abort]);
});
