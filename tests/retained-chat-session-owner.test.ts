import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CompletedChatTurn } from '../plugin/src/search/controller';
import { RetainedChatSessionStore } from '../plugin/src/search/retained-chat-session-owner';

test('GC-01(d): retained-session view is frozen and a stale history cannot commit after clearing', () => {
  const store = new RetainedChatSessionStore();
  const session = store.open(1, undefined)!;
  const view = store.get(session)!;
  const turn = Object.freeze({
    id: 'synthetic-turn',
  }) as unknown as CompletedChatTurn;

  assert.equal(store.get(session), view);
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(view.history), true);
  assert.throws(() => {
    (view as { history: unknown }).history = [];
  }, TypeError);

  const initial = view.history;
  assert.equal(
    store.commit(session, initial, [turn], undefined, 1, 10, (history) => history.length),
    true,
  );
  const committed = view.history;
  assert.equal(committed.length, 1);
  assert.equal(Object.isFrozen(committed), true);

  assert.equal(store.clearHistory(session, committed), true);
  assert.notEqual(view.history, committed);
  assert.equal(
    store.commit(session, committed, [turn], undefined, 2, 10, (history) => history.length),
    false,
  );
  assert.equal(view.history.length, 0);
});
