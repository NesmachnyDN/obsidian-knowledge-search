import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatedSetupActions } from '../plugin/src/search/settings-setup-actions';
import type { DraftResult } from '../plugin/src/search/settings-draft';

test('setup actions validate at save time and preserve the draft after invalid input or failed commit', async () => {
  const events: string[] = [];
  let result: DraftResult<number> = { ok: false, field: 'synthetic', message: 'invalid' };
  let persisted = false;
  const actions = validatedSetupActions({
    validate: () => result,
    commit: async (value) => {
      events.push('commit:' + value);
      return persisted;
    },
    invalid: (message) => {
      events.push(message);
    },
    close: () => {
      events.push('close');
    },
  });
  await actions.save();
  assert.deepEqual(events, ['invalid']);
  result = { ok: true, value: 42 };
  await actions.save();
  assert.deepEqual(events, ['invalid', 'commit:42']);
  persisted = true;
  await actions.save();
  assert.deepEqual(events, ['invalid', 'commit:42', 'commit:42', 'close']);
});

test('cancel discards without validation or a write', () => {
  let closed = false;
  const actions = validatedSetupActions({
    validate: () => {
      throw new Error('unexpected validation');
    },
    commit: async () => {
      throw new Error('unexpected commit');
    },
    invalid: () => {
      throw new Error('unexpected error');
    },
    close: () => {
      closed = true;
    },
  });
  actions.cancel();
  assert.equal(closed, true);
});
