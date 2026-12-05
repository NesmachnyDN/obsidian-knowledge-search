import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { ChatTurnPresentation } from '../plugin/src/search/chat-turn-presentation';
import { ChatViewSession, type ChatTurnView } from '../plugin/src/search/chat-view-session';
import { ChatDom } from '../plugin/src/search/chat-layout';
import type {
  RetainedChatClassificationDraft,
  RetainedChatGenerationPreview,
  SearchController,
} from '../plugin/src/search/controller';
import type { ProviderConfig } from '../plugin/src/ai/contracts';
import { PROTOCOL, hash } from '../plugin/src/standalone/contracts';
import { TestElement } from './chat-host-fixture';

function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function syntheticView(): ChatTurnView {
  const sourceSha256 = hash('fixture');
  return {
    scope: {
      selector: { mode: 'vault-wide' },
      rootId: hash('root'),
      generationId: 'generation',
      sources: [{ sourceId: 'a.md', sourceSha256 }],
      coverage: { eligible: 1, excluded: 0, partial: 0, unsupported: 'unknown' },
    },
    response: {
      protocolVersion: PROTOCOL,
      requestId: 'fixture',
      requestedMode: 'lexical',
      executedMode: 'lexical',
      status: 'ok',
      indexGenerationId: 'generation',
      capabilityReadiness: { lexical: 'ready', dense: 'unavailable' },
      hits: [
        {
          sourceId: 'a.md',
          sourceSha256,
          originalExcerpt: 'synthetic evidence',
          sourceLocators: [],
          rank: 1,
          lexicalRank: 1,
          retrievalMode: 'lexical',
          indexGenerationId: 'generation',
          score: 1,
          headings: [],
          wikiLinks: [],
          properties: [],
        },
      ],
      error: null,
      staleSourceCount: 0,
    },
  };
}

function syntheticConsent() {
  const stamp = { hostId: 'fixture', epoch: 1 };
  const draft: RetainedChatClassificationDraft = {
    id: 'draft',
    credentialStamp: stamp,
    question: {
      id: 'question',
      digest: hash('question'),
      text: 'question',
      classification: 'synthetic',
    },
    priorQuestions: [],
    evidence: [],
  };
  const config: ProviderConfig = {
    state: 'configured',
    transport: 'local',
    origin: 'http://127.0.0.1:1',
    identity: { model: 'synthetic', revision: 'v1' },
    limits: {
      timeoutMs: 1000,
      maxInputBytes: 4096,
      maxCandidates: 3,
      maxOutputTokens: 32,
      maxConcurrent: 1,
    },
  };
  const preview: RetainedChatGenerationPreview = {
    ...draft,
    scopeDigest: hash('scope'),
    scopeId: 'scope',
    config,
    expiresUnixMs: 100,
    inputBytes: 10,
    composedQuestion: draft.question,
  };
  return { stamp, draft, config, preview };
}

function fixture() {
  const events: string[] = [];
  const { stamp, draft, config, preview } = syntheticConsent();
  const preparing = deferred<RetainedChatGenerationPreview>();
  const confirming =
    deferred<Awaited<ReturnType<SearchController['confirmRetainedChatGeneration']>>>();
  let sends = 0;
  let sentPreview: RetainedChatGenerationPreview | undefined;
  const controller = {
    sourceAuthorityRevision: () => 1,
    sourceAuthorityCurrent: () => true,
    status: () => ({ generationId: 'generation' }),
    openRetainedChatSession: () => ({}),
    closeRetainedChatSession: () => events.push('close'),
    cancelRetainedChatTurn: () => events.push('cancel'),
    bindRetainedGenerationCredential: async () => stamp,
    createRetainedChatClassificationDraft: () => draft,
    attestRetainedChatClassification: () => draft,
    prepareRetainedChatGeneration: () => preparing.promise,
    confirmRetainedChatGeneration: (
      _session: object,
      _owner: object,
      value: RetainedChatGenerationPreview,
    ) => {
      sends++;
      sentPreview = value;
      return confirming.promise;
    },
  };
  const chat = new ChatViewSession(
    controller as unknown as ConstructorParameters<typeof ChatViewSession>[0],
    () => 'config',
    () => 'settings',
    () => true,
    () => false,
  );
  const work = new TestElement();
  const coverage = new TestElement('p');
  const presentation = {
    clearPrior: () => {},
    resetScope: () => {},
    clearWork: () => {
      work.replaceChildren();
      coverage.textContent = '';
    },
    clearTranscript: () => {},
    setPhase: () => {},
    setSendEnabled: () => {},
  };
  const workflow = new ChatTurnPresentation(
    controller,
    chat,
    new ChatDom((node) => work.contains(node as unknown as TestElement)),
    (en) => en,
    {
      work: () => work as unknown as HTMLElement,
      coverage: () => coverage as unknown as HTMLElement,
      generationSettings: () => config,
      presentation: () => presentation,
      live: (generation, session) => chat.live(generation, session, false),
      retireTurn: () => {
        events.push('retire');
        chat.retireTurn(presentation);
      },
      tell: (text) => events.push(text),
      error: (code) => events.push('error:' + code),
      failure: () => events.push('failure'),
      refreshHistory: async () => {
        events.push('refresh');
      },
      focusQuestion: () => events.push('focus'),
    },
  );
  const view = syntheticView();
  function button(text: string) {
    const node = work.all().find((el) => el.textContent === text);
    assert.ok(node?.onclick, text);
    return node;
  }
  function reopen() {
    chat.reset(true, presentation);
    chat.pin();
    chat.state.select({ mode: 'vault-wide' });
    const { generation } = chat.state.begin();
    const session = chat.open(),
      owner = {};
    chat.setOwner(owner);
    workflow.showRetrieved(view, 'question', 1, generation, session, owner);
    return { session, owner };
  }
  async function beginPreview() {
    const password = work.all().find((el) => el.type === 'password')!;
    password.value = 'synthetic-token';
    button('Review data for AI answer').onclick!();
    assert.equal(password.value, '');
    await setImmediate();
    for (const select of work
      .all()
      .filter((el) => el.attributes.get('aria-label') === 'Classification'))
      select.value = 'synthetic';
    button('Review request').onclick!();
    assert.equal(chat.currentPhase, 'working');
  }
  return {
    chat,
    work,
    coverage,
    events,
    preview,
    preparing,
    confirming,
    button,
    reopen,
    beginPreview,
    sends: () => sends,
    sentPreview: () => sentPreview,
  };
}

test('GC-05: delayed preparation cannot render a preview in a replacement session', async () => {
  const f = fixture();
  f.reopen();
  await f.beginPreview();
  const next = f.reopen();
  const children = [...f.work.children],
    coverage = f.coverage.textContent;
  f.events.length = 0;
  f.preparing.settle(f.preview);
  await setImmediate();
  assert.equal(f.chat.currentSession, next.session);
  assert.equal(f.chat.currentOwner, next.owner);
  assert.equal(f.chat.currentPhase, 'retrieved');
  assert.deepEqual(f.work.children, children);
  assert.equal(f.coverage.textContent, coverage);
  assert.deepEqual(f.events, []);
  assert.equal(f.sends(), 0);
});

for (const success of [true, false]) {
  test(
    'GC-05: stale confirmation cannot publish or retire replacement (' + success + ')',
    async () => {
      const f = fixture();
      f.reopen();
      await f.beginPreview();
      f.preparing.settle(f.preview);
      await setImmediate();
      const send = f.button('Send once');
      send.onclick!();
      send.onclick!();
      assert.equal(f.sends(), 1);
      assert.equal(f.sentPreview(), f.preview);
      assert.equal(f.chat.currentPhase, 'working');
      const next = f.reopen();
      f.events.length = 0;
      f.confirming.settle(
        success
          ? { apiVersion: 1, ok: true, value: [] }
          : { apiVersion: 1, ok: false, error: 'CANCELLED' },
      );
      await setImmediate();
      send.onclick!();
      assert.equal(f.sends(), 1);
      assert.equal(f.chat.currentSession, next.session);
      assert.equal(f.chat.currentOwner, next.owner);
      assert.equal(f.chat.currentPhase, 'retrieved');
      assert.deepEqual(f.events, []);
    },
  );
}
