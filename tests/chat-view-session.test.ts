import assert from 'node:assert/strict';
import test from 'node:test';
import type { SearchController } from '../plugin/src/search/controller';
import { ChatViewSession } from '../plugin/src/search/chat-view-session';

for (const oldSuccess of [true, false]) {
  test(`GC-05: delayed verified history (${oldSuccess ? 'success' : 'error'}) cannot publish or retire a reopened session`, async () => {
    type Result = Awaited<ReturnType<SearchController['readVerifiedRetainedChatHistory']>>;
    const reads: { session: object; settle: (result: Result) => void }[] = [];
    const closed: object[] = [];
    const events: string[] = [];
    const controller = {
      sourceAuthorityRevision: () => 7,
      sourceAuthorityCurrent: (revision: number) => revision === 7,
      sourceIdentityCurrent: (revision: number) => revision === 7,
      status: () => ({ generationId: 'generation' }),
      openRetainedChatSession: () => ({}),
      closeRetainedChatSession: (session: object) => closed.push(session),
      cancelRetainedChatTurn: () => {},
      readRetainedChatHistory: () => [],
      readVerifiedRetainedChatHistory: (session: object) =>
        new Promise<Result>((settle) => reads.push({ session, settle })),
    } as unknown as SearchController;
    const presentation = {
      clearPrior: () => {},
      resetScope: () => {},
      clearWork: () => {},
      clearTranscript: () => events.push('transcript'),
      setPhase: () => {},
      setSendEnabled: () => {},
      disposed: () => false,
      error: () => events.push('error'),
      render: () => events.push('render'),
    };
    const chat = new ChatViewSession(
      controller,
      () => 'config',
      () => 'settings',
      () => true,
      () => false,
    );
    chat.pin();
    chat.state.select({ mode: 'vault-wide' });
    const { generation } = chat.state.begin();
    const first = chat.open();
    const old = chat.refreshHistory(generation, first, 'old', new Set(), presentation);
    assert.equal(chat.readingHistory, true);
    assert.equal(reads[0]!.session, first);
    chat.reset(true, presentation);
    chat.pin();
    chat.state.select({ mode: 'vault-wide' });
    const nextGeneration = chat.state.begin().generation;
    const reopened = chat.open();
    const next = chat.refreshHistory(nextGeneration, reopened, 'new', new Set(), presentation);
    assert.equal(reads[1]!.session, reopened);
    assert.deepEqual(closed, [first]);
    assert.notEqual(reopened, first);
    events.length = 0;
    reads[0]!.settle(
      oldSuccess
        ? { apiVersion: 1, ok: true, value: [] }
        : { apiVersion: 1, ok: false, error: 'CANCELLED' },
    );
    await old;
    assert.deepEqual(events, []);
    assert.equal(chat.currentSession, reopened);
    assert.equal(chat.readingHistory, true);
    assert.deepEqual(closed, [first]);
    assert.equal(chat.live(generation, first, false), false);
    reads[1]!.settle({ apiVersion: 1, ok: true, value: [] });
    await next;
    assert.deepEqual(events, ['transcript', 'render']);
    assert.equal(chat.readingHistory, false);
    assert.equal(chat.currentSession, reopened);
  });
}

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
