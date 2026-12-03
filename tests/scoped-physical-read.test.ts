import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScopedOperationLifecycle } from '../plugin/src/search/scoped-retrieval-owner';

test('scoped physical reads recheck currentness and settle only their own claim', async () => {
  const abort = new AbortController();
  const operation = new ScopedOperationLifecycle<string, undefined>({
    abort,
    context: { signal: abort.signal, deadlineUnixMs: 1 },
    revision: 1,
    sourceRevision: 7,
    resolve: () => {},
  });
  let current = true;
  let checks = 0;

  const value = await operation
    .read(
      () => {
        checks++;
        if (!current) throw Error('SUPERSEDED');
      },
      async () => {
        current = false;
        return 'read';
      },
    )
    .catch((error: unknown) => (error as Error).message);

  assert.equal(value, 'SUPERSEDED');
  assert.equal(checks, 2);
  assert.equal(operation.physicalReads, 0);
});
