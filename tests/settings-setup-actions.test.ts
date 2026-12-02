import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validatedSetupActions,
  commitCurrentDraft,
  runLocalPreview,
} from '../plugin/src/search/settings-setup-actions';
import { defaultSettings } from '../plugin/src/search/settings';
import { asynchronousGate } from './helpers/standalone-fixture';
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

test('revision-bound commit never closes a newer draft, and retains failed drafts', async () => {
  const settings = defaultSettings();
  const gate = asynchronousGate();
  let current = true,
    closed = 0;
  const error = { textContent: '' } as HTMLElement;
  const pending = commitCurrentDraft(
    async (change) => {
      change(settings);
      gate.enter();
      await gate.held;
      return true;
    },
    (s) => {
      s.topK = 7;
    },
    error,
    () => current,
    () => {
      closed++;
    },
  );
  await gate.entered;
  current = false;
  gate.release();
  await pending;
  assert.equal(settings.topK, 7);
  assert.equal(closed, 0);
  current = true;
  const change = () => {};
  const close = () => {
    closed++;
  };
  await commitCurrentDraft(
    async () => false,
    change,
    error,
    () => current,
    close,
  );
  assert.equal(closed, 0);
  await commitCurrentDraft(
    async () => true,
    change,
    error,
    () => current,
    close,
  );
  assert.equal(closed, 1);
});

test('local policy preview rejects invalid input and discards late success or failure', async () => {
  const error = { textContent: '' };
  const result = { textContent: '' };
  let revision = 0,
    calls = 0,
    valid = false;
  const ports = {
    message: (source: string) => source,
    parse: () => (valid ? 1 : null),
    preview: async (_config: number) => {
      calls++;
      return 'verified';
    },
    invalid: 'invalid',
    error,
    result,
    begin: () => ++revision,
    current: (started: number) => revision === started,
    format: (decision: string) => decision,
  };
  await runLocalPreview(ports);
  assert.equal(error.textContent, 'invalid');
  assert.equal(calls, 0);
  valid = true;
  await runLocalPreview(ports);
  assert.equal(result.textContent, 'verified');
  assert.equal(calls, 1);
  for (const fail of [false, true]) {
    const gate = asynchronousGate();
    const pending = runLocalPreview({
      ...ports,
      preview: async () => {
        gate.enter();
        await gate.held;
        if (fail) throw new Error('retired');
        return 'late';
      },
    });
    await gate.entered;
    revision++;
    result.textContent = 'new draft';
    gate.release();
    await pending;
    assert.equal(result.textContent, 'new draft');
  }
  await runLocalPreview({
    ...ports,
    preview: async () => {
      throw new Error('current failure');
    },
  });
  assert.equal(result.textContent, 'Local preview unavailable.');
});
