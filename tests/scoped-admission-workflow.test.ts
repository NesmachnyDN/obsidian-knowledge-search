import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SearchController } from '../plugin/src/search/controller';
import type { ActiveScopedRetrieval } from '../plugin/src/search/retained-chat-contracts';
import type { ChatScopeLease } from '../plugin/src/standalone/engine';
import { hash, type SearchRequest, type SearchResponse } from '../plugin/src/standalone/contracts';

test('scoped reservation fences reentrant configuration and stale cancellation of a successor', async () => {
  const selector = { mode: 'vault-wide' } as const;
  const request = { requestId: 'reservation', query: 'fixture', limit: 1 };
  const generation = hash('scoped-admission-generation');
  const rootId = hash('scoped-admission-root');
  const signals: AbortSignal[] = [];
  let resolveFirst!: (lease: ChatScopeLease) => void;
  const firstCapture = new Promise<ChatScopeLease>((resolve) => {
    resolveFirst = resolve;
  });
  const result = (input: Pick<SearchRequest, 'requestId'>): SearchResponse => ({
    protocolVersion: 2,
    requestId: input.requestId,
    requestedMode: 'lexical',
    executedMode: 'lexical',
    status: 'ok',
    error: null,
    indexGenerationId: generation,
    hits: [],
    staleSourceCount: 0,
    capabilityReadiness: { lexical: 'ready', dense: 'unavailable' },
  });
  const lease: ChatScopeLease = {
    snapshot: {
      selector,
      rootId,
      generationId: generation,
      sources: [],
      coverage: { eligible: 0, excluded: 0, partial: 0, unsupported: 'unknown' },
    },
    current: () => true,
    verify: async () => {},
    search: async (input) => result(input),
  };
  const nested: ReturnType<SearchController['startScopedChatRetrieval']>[] = [];
  let probe = false;
  const controller = new SearchController(async () => {}, undefined, undefined, undefined, {
    config: () => {
      if (probe) {
        probe = false;
        nested.push(controller.startScopedChatRetrieval(selector, request));
      }
      return { state: 'disabled' };
    },
    scopeId: () => rootId,
    verify: async () => {},
  });
  try {
    controller.attach({
      search: async () => result(request),
      status: () => ({
        status: 'ready',
        generationId: generation,
        sources: 0,
        records: 0,
        busy: false,
        error: null,
        maintenanceWarning: null,
      }),
      captureChatScope: async (_selection, signal) => {
        signals.push(signal);
        return signals.length === 1 ? firstCapture : lease;
      },
      cancel: () => true,
      resume: () => {},
      rebuild: () => {},
    });
    probe = true;
    const first = controller.startScopedChatRetrieval(selector, request);
    assert.deepEqual(await nested[0]?.result, { apiVersion: 1, ok: false, error: 'BUSY' });
    const internal = controller as unknown as { readonly scopedRetrieval?: ActiveScopedRetrieval };
    const exact = internal.scopedRetrieval!;
    const seen: boolean[] = [];
    exact.abort.signal.addEventListener('abort', () => {
      seen.push(exact.retired, internal.scopedRetrieval === exact);
    });
    first.cancel();
    assert.deepEqual(seen, [true, true]);
    assert.deepEqual(await first.result, { apiVersion: 1, ok: false, error: 'CANCELLED' });
    const blocked = controller.startScopedChatRetrieval(selector, request);
    assert.deepEqual(await blocked.result, { apiVersion: 1, ok: false, error: 'BUSY' });
    assert.equal(internal.scopedRetrieval, exact);
    resolveFirst(lease);
    await new Promise<void>((resolve) => setImmediate(resolve));
    probe = true;
    const successor = controller.startScopedChatRetrieval(selector, request);
    const successorOwner = internal.scopedRetrieval;
    assert.ok(successorOwner && successorOwner !== exact);
    first.cancel();
    blocked.cancel();
    assert.equal(internal.scopedRetrieval, successorOwner);
    assert.deepEqual(await nested[1]?.result, { apiVersion: 1, ok: false, error: 'BUSY' });
    assert.equal((await successor.result).ok, true);
    assert.equal(signals.length, 2);
    assert.equal(signals[0]?.aborted, true);
    assert.equal(signals[1]?.aborted, false);
  } finally {
    resolveFirst(lease);
    controller.dispose();
  }
});
