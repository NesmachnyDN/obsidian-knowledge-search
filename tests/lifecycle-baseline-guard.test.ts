import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InitialBaselinePublicationError,
  type InitialBaselineCommitGuard,
} from '../plugin/src/ai/lifecycle-ledger';
import { withLifecycleLedgerFixture as fixture } from './helpers/lifecycle-ledger-fixture';

const unavailable = { code: 'LIFECYCLE_LEDGER_UNAVAILABLE' };

for (const mode of ['initialize', 'commit'] as const) {
  test(`${mode}: invalid initial guard is rejected without poisoning the existing ledger`, async () => {
    await fixture(async (f) => {
      const ledger = await f.open();
      const before = mode === 'commit' ? await ledger.initializeEmptyEpoch() : null;
      const run = (guard: InitialBaselineCommitGuard) =>
        before
          ? ledger.commitInitialBaseline(before.anchor.snapshotSha256, [], guard)
          : ledger.initializeEmptyEpochForInitialBaseline(guard);
      const valid = {
        signal: new AbortController().signal,
        current: () => true,
        revalidate: async () => true,
      };
      for (const invalid of [{ signal: {} }, { current: null }, { revalidate: null }]) {
        await assert.rejects(
          run({ ...valid, ...invalid } as InitialBaselineCommitGuard),
          unavailable,
        );
        assert.deepEqual(await ledger.read(), before);
      }
      const published = await run(valid);
      assert.equal(published.snapshot.revision, before ? 1 : 0);
      assert.equal(published.snapshot.baselineAdmitted, before !== null);
      assert.deepEqual(published.snapshot.entries, []);
    });
  });

  test(`${mode}: host denial, throw and abort cannot publish initial baseline evidence`, async () => {
    for (const reason of ['false', 'throw', 'abort'] as const) {
      await fixture(async (f) => {
        const ledger = await f.open();
        const before = mode === 'commit' ? await ledger.initializeEmptyEpoch() : null;
        const controller = new AbortController();
        const guard = {
          signal: controller.signal,
          current: () => {
            if (reason === 'throw') throw Error('synthetic host lost');
            if (reason === 'abort') controller.abort();
            return reason !== 'false';
          },
          revalidate: async () => true,
        };
        const pending = before
          ? ledger.commitInitialBaseline(before.anchor.snapshotSha256, [], guard)
          : ledger.initializeEmptyEpochForInitialBaseline(guard);
        await assert.rejects(
          pending,
          (e: unknown) => e instanceof InitialBaselinePublicationError && e.outcome === 'denied',
        );
        await ledger.close();
        const reopened = await f.open();
        assert.deepEqual(await reopened.read(), before);
      });
    }
  });
}
