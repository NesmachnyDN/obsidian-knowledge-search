import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ScopedOperationLifecycle,
  ScopedRetrievalSlot,
} from '../plugin/src/search/scoped-retrieval-owner';

function turn(revision: number) {
  const abort = new AbortController();
  return new ScopedOperationLifecycle<string, undefined>({
    abort,
    context: { signal: abort.signal, deadlineUnixMs: 1 },
    revision,
    sourceRevision: 7,
    resolve: () => {},
  });
}

test('retired scoped work holds the exact slot until both work and a physical read settle', () => {
  const slot = new ScopedRetrievalSlot<ReturnType<typeof turn>>();
  const first = turn(1);
  slot.reserve(first);
  const endRead = first.beginPhysicalRead();

  assert.equal(first.seal(), true);
  assert.equal(first.seal(), false);
  assert.equal(first.abort.signal.aborted, false, 'logical seal precedes physical abort');
  first.finishWork();
  slot.releaseRetired(false);
  assert.equal(slot.current, first);

  endRead();
  endRead();
  slot.releaseRetired(true);
  assert.equal(slot.current, first);
  slot.releaseRetired(false);
  assert.equal(slot.current, undefined);

  const replacement = turn(2);
  slot.reserve(replacement);
  slot.release(first);
  assert.equal(slot.current, replacement);
});

test('scoped operation identity exposes no writable lifecycle flags', () => {
  const first = turn(1);
  assert.equal(Object.isFrozen(first), true);
  assert.throws(() => {
    (first as { inFlight: boolean }).inFlight = false;
  }, TypeError);
  assert.equal(first.inFlight, true);
  first.finishWork();
  assert.equal(first.inFlight, false);
});
