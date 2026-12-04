import assert from 'node:assert/strict';
import test from 'node:test';
import type { SearchController } from '../plugin/src/search/controller';
import { ChatViewSession } from '../plugin/src/search/chat-view-session';

test('GC-05: close/reopen retires a pending history read and rejects its stale callback', () => {
  const closed: object[] = [];
  const controller = {
    sourceAuthorityRevision: () => 7,
    sourceAuthorityCurrent: (revision: number) => revision === 7,
    sourceIdentityCurrent: (revision: number) => revision === 7,
    status: () => ({ generationId: 'generation' }),
    openRetainedChatSession: () => ({}),
    closeRetainedChatSession: (session: object) => closed.push(session),
    cancelRetainedChatTurn: () => {},
    readRetainedChatHistory: () => [],
  } as unknown as SearchController;
  const presentation = {
    clearPrior: () => {},
    resetScope: () => {},
    clearWork: () => {},
    clearTranscript: () => {},
    setPhase: () => {},
    setSendEnabled: () => {},
  };
  const chat = new ChatViewSession(
    controller,
    () => 'configured-local-generation',
    () => 'properties-on',
    () => true,
    () => false,
  );

  chat.pin();
  chat.state.select({ mode: 'vault-wide' });
  const { generation } = chat.state.begin();
  const first = chat.open();
  chat.readingHistory = true;

  chat.reset(true, presentation);
  chat.pin();
  const reopened = chat.open();

  assert.deepEqual(closed, [first]);
  assert.notEqual(reopened, first);
  assert.equal(chat.live(generation, first, false), false);
});

test('GC-05: a settled old retrieval cannot read or publish into a reopened view', async () => {
  type Turn = ReturnType<SearchController['startRetainedChatTurn']>;
  type Result = Awaited<Turn['result']>;
  let settle!: (result: Result) => void;
  const pending = new Promise<Result>((resolve) => {
    settle = resolve;
  });
  const events: string[] = [];
  let reads = 0;
  const controller = {
    sourceAuthorityRevision: () => 1,
    sourceAuthorityCurrent: () => true,
    status: () => ({ generationId: 'generation' }),
    openRetainedChatSession: () => ({}),
    startRetainedChatTurn: () => ({ owner: {}, result: pending }),
    cancelRetainedChatTurn: () => events.push('cancel'),
    closeRetainedChatSession: () => events.push('close'),
    readRetainedChatTurn: () => {
      reads++;
      throw new Error('stale read');
    },
  } as unknown as SearchController;
  const chat = new ChatViewSession(
    controller,
    () => 'config',
    () => 'settings',
    () => true,
    () => false,
  );
  const presentation = {
    clearPrior: () => events.push('prior'),
    resetScope: () => events.push('scope'),
    clearWork: () => events.push('work'),
    clearTranscript: () => events.push('transcript'),
    setPhase: (phase: string) => events.push(phase),
    setSendEnabled: () => {},
    disposed: () => false,
    question: () => 'synthetic',
    request: () =>
      ({ requestId: 'synthetic', query: 'synthetic', limit: 1, matchMode: 'terms' }) as ReturnType<
        typeof import('../plugin/src/search/controller').uiRequest
      >,
    clearCoverage: () => {},
    searching: () => {},
    retrieved: () => events.push('retrieved'),
    error: () => events.push('error'),
    failure: () => events.push('failure'),
  };
  chat.pin();
  chat.state.select({ mode: 'vault-wide' });
  const first = chat.retrieve(presentation);
  const old = chat.currentSession;
  events.length = 0;
  chat.reset(true, presentation);
  chat.pin();
  chat.state.select({ mode: 'vault-wide' });
  const replacement = chat.open();
  assert.notEqual(replacement, old);
  assert.deepEqual(events, ['prior', 'work', 'idle', 'cancel', 'transcript', 'close', 'scope']);
  settle({ apiVersion: 1, ok: false, error: 'CANCELLED' });
  await first;
  assert.equal(reads, 0);
  assert.equal(chat.currentSession, replacement);
  assert.deepEqual(events, ['prior', 'work', 'idle', 'cancel', 'transcript', 'close', 'scope']);
});
