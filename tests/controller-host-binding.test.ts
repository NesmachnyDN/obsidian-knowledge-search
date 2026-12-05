import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SearchController } from '../plugin/src/search/controller';
import type { Engine } from '../plugin/src/search/retained-chat-contracts';
import { hash } from '../plugin/src/standalone/contracts';

function engine(cancel: () => boolean = () => true): Engine {
  return {
    status: () => ({
      status: 'ready',
      generationId: hash('binding'),
      sources: 0,
      records: 0,
      busy: false,
      error: null,
      maintenanceWarning: null,
    }),
    search: async () => ({
      protocolVersion: 2,
      requestId: 'binding',
      requestedMode: 'lexical',
      executedMode: 'lexical',
      status: 'ok',
      indexGenerationId: hash('binding'),
      hits: [],
      capabilityReadiness: { lexical: 'ready', dense: 'unavailable' },
      error: null,
      staleSourceCount: 0,
    }),
    cancel,
    resume: () => {},
    rebuild: () => {},
  };
}

test('engine replacement during initial invalidation prevents stale physical control', () => {
  const c = new SearchController(async () => {});
  let calls = 0;
  const first = engine(() => {
    calls++;
    return true;
  });
  const next = engine();
  c.attach(first);
  const result = c.control('pause', { invalidate: () => c.attach(next) });
  assert.deepEqual(result, { apiVersion: 1, ok: false, error: 'SUPERSEDED' });
  assert.equal(calls, 0);
  assert.equal(c.status().paused, false);
  c.dispose();
});

test('reentrant engine cancel cannot publish paused state on successor', () => {
  const c = new SearchController(async () => {});
  c.attach(
    engine(() => {
      c.attach(engine());
      return true;
    }),
  );
  assert.deepEqual(c.control('pause'), { apiVersion: 1, ok: false, error: 'SUPERSEDED' });
  assert.equal(c.status().paused, false);
  c.dispose();
});

test('stale preview release cannot remove successor and terminal seal precedes abort', () => {
  const c = new SearchController(async () => {});
  c.attach(engine());
  const first = c.beginLocalPolicyPreview();
  assert.equal(first.current(), true);
  c.cancelLocalPolicyPreview();
  assert.equal(first.signal.aborted, true);
  assert.equal(first.current(), false);
  const next = c.beginLocalPolicyPreview();
  first.release();
  assert.equal(next.current(), true);
  assert.throws(() => c.beginLocalPolicyPreview(), { message: 'SOURCE_REJECTED' });
  let currentAtAbort: boolean | undefined;
  next.signal.addEventListener('abort', () => {
    currentAtAbort = next.current();
  });
  c.sealTerminal();
  assert.equal(next.current(), false);
  assert.equal(next.signal.aborted, false);
  c.dispose();
  assert.equal(next.signal.aborted, true);
  assert.equal(currentAtAbort, false);
});
