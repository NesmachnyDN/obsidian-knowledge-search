import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EvidencePreviewExpiryOwner,
  type ExpiryScheduler,
} from '../plugin/src/search/evidence-preview-expiry-owner';

test('expiry owner replaces, cancels, and rejects stale callbacks per role', () => {
  const callbacks = new Map<number, () => void>();
  const cancelled: number[] = [];
  let next = 0;
  const scheduler: ExpiryScheduler<number> = {
    schedule(callback) {
      const handle = ++next;
      callbacks.set(handle, callback);
      return handle;
    },
    cancel(handle) {
      cancelled.push(handle);
    },
  };
  const expired: string[] = [];
  const owner = new EvidencePreviewExpiryOwner<'reranking' | 'generation', string, number>(
    (role, value) => expired.push(`${role}:${value}`),
    scheduler,
  );

  owner.schedule('generation', 'old', 1);
  const stale = callbacks.get(1)!;
  owner.schedule('generation', 'current', 1);
  owner.schedule('reranking', 'other', 1);
  assert.deepEqual(cancelled, [1]);
  assert.deepEqual(owner.snapshot(), { generation: 2, reranking: 3 });
  stale();
  assert.deepEqual(expired, []);
  assert.equal(owner.cancel('reranking'), true);
  callbacks.get(3)!();
  callbacks.get(2)!();
  assert.deepEqual(expired, ['generation:current']);
  assert.deepEqual(owner.snapshot(), {});
});
