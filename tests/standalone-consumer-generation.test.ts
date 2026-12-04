import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, search, error, publishSource } from './helpers/standalone-fixture';

test('chat and dense leases share canonical revision and cannot revive after reconciliation', async () => {
  const { engine, root, cleanup } = await setup({ 'a.md': 'needle old', 'b.md': 'needle stable' });
  const signal = new AbortController().signal;
  const selector = { mode: 'selected', kind: 'active-note', sourceId: 'a.md' };
  const query = { requestId: 'consumer-generation', query: 'needle', limit: 10 };
  try {
    const chat = await engine.captureChatScope(selector, signal);
    const dense = await engine.captureDenseCorpus(['a.md'], 8, signal);
    const initial = await engine.search(search('needle'));
    assert.equal(chat.snapshot.generationId, initial.indexGenerationId);
    assert.equal(dense.lexicalGenerationId, initial.indexGenerationId);
    assert.ok(chat.current() && dense.current());

    await publishSource(root, engine, 'a.md', 'needle new');
    assert.equal(chat.current(), false);
    assert.equal(dense.current(), false);
    await assert.rejects(chat.search(query), error('SCOPE_CHANGED'));
    await assert.rejects(dense.verify(dense.evidence[0]!), error('SOURCE_STALE'));

    const basic = await engine.search(search('needle'));
    const nextChat = await engine.captureChatScope(selector, signal);
    const nextDense = await engine.captureDenseCorpus(['a.md'], 8, signal);
    assert.notEqual(basic.indexGenerationId, initial.indexGenerationId);
    assert.equal(nextChat.snapshot.generationId, basic.indexGenerationId);
    assert.equal(nextDense.lexicalGenerationId, basic.indexGenerationId);
    const scoped = await nextChat.search(query);
    assert.deepEqual(
      scoped.hits.map((hit) => hit.originalExcerpt),
      ['needle new'],
    );
    assert.equal(nextDense.evidence[0]!.originalExcerpt, 'needle new');
    await nextDense.verify(nextDense.evidence[0]!);
    assert.ok(nextChat.current() && nextDense.current());
    assert.equal(chat.current(), false);
    assert.equal(dense.current(), false);
  } finally {
    await cleanup();
  }
});
