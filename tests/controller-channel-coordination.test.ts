import assert from 'node:assert/strict';
import test from 'node:test';
import { SearchController, uiRequest } from '../plugin/src/search/controller';
import type { Engine } from '../plugin/src/search/retained-chat-contracts';
import type { EvidenceHit, SearchResponse } from '../plugin/src/standalone/contracts';
import type { NavigationAuthority } from '../plugin/src/search/navigation';
import { hash } from '../plugin/src/standalone/contracts';
import { loopbackEvidence } from './helpers/loopback-evidence-fixture';

const hit = loopbackEvidence(
  hash('channel-fixture'),
  [{ text: 'synthetic navigation' }],
  'channel-',
).hits[0]!;
const generationId = hit.indexGenerationId;
function engine(): Engine {
  const response: SearchResponse = {
    protocolVersion: 2,
    requestId: 'channel-fixture',
    requestedMode: 'lexical',
    executedMode: 'lexical',
    status: 'ok',
    indexGenerationId: generationId,
    hits: [hit],
    capabilityReadiness: { lexical: 'ready', dense: 'unavailable' },
    error: null,
    staleSourceCount: 0,
  };
  return {
    search: async () => response,
    status: () => ({
      status: 'ready',
      generationId,
      sources: 1,
      records: 1,
      busy: false,
      error: null,
      maintenanceWarning: null,
    }),
    cancel: () => true,
    resume: () => {},
    rebuild: () => {},
  };
}

test('GC-01: Basic navigation preserves one-argument callback and rejects reentrant supersession', async () => {
  let controller!: SearchController;
  const calls: [EvidenceHit, NavigationAuthority?][] = [];
  controller = new SearchController(async (...args) => {
    calls.push(args);
    assert.notEqual(args[0], hit);
    controller.invalidate();
  });
  try {
    controller.attach(engine());
    assert.equal((await controller.search(uiRequest('navigation', 1))).ok, true);
    assert.deepEqual(await controller.open(0), { apiVersion: 1, ok: false, error: 'SUPERSEDED' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.length, 1);
    assert.equal(controller.snapshot().response, null);
  } finally {
    controller.dispose();
  }
});

test('GC-01: validation precedes disabled admission for both Basic and Graph channels', async () => {
  const controller = new SearchController(async () => {});
  controller.dispose();
  assert.deepEqual(await controller.search(null), {
    apiVersion: 1,
    ok: false,
    error: 'INVALID_REQUEST',
  });
  assert.deepEqual(await controller.search(uiRequest('valid', 1)), {
    apiVersion: 1,
    ok: false,
    error: 'DISABLED',
  });
  assert.deepEqual(await controller.graphSearch(null), {
    apiVersion: 1,
    ok: false,
    error: 'GRAPH_REQUEST_INVALID',
  });
});

test('GC-01: retained identity remains host-local even for empty verified history', async () => {
  const first = new SearchController(async () => {});
  const second = new SearchController(async () => {});
  try {
    const owner = first.openRetainedChatSession();
    const foreign = second.openRetainedChatSession();
    assert.deepEqual(first.readRetainedChatHistory(owner), []);
    assert.deepEqual(await first.readVerifiedRetainedChatHistory(owner), {
      apiVersion: 1,
      ok: true,
      value: [],
    });
    assert.deepEqual(await first.readVerifiedRetainedChatHistory(foreign), {
      apiVersion: 1,
      ok: false,
      error: 'CANCELLED',
    });
    first.closeRetainedChatSession(foreign);
    assert.deepEqual(first.readRetainedChatHistory(owner), []);
    first.closeRetainedChatSession(owner);
    assert.deepEqual(await first.readVerifiedRetainedChatHistory(owner), {
      apiVersion: 1,
      ok: false,
      error: 'CANCELLED',
    });
  } finally {
    first.dispose();
    second.dispose();
  }
});
