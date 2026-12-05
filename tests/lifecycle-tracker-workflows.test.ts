import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NewMaterialTracker, type LifecycleContext } from '../plugin/src/ai/new-material-tracker';
import { hash } from '../plugin/src/standalone/contracts';
import { baseline, withLifecycleLedgerFixture } from './helpers/lifecycle-ledger-fixture';

function opened(rootId: string) {
  const context: LifecycleContext = {
    rootId,
    scopeId: hash('workflow-scope'),
    rulesRevision: hash('workflow-rules'),
    host: {},
    session: {},
  };
  const tracker = new NewMaterialTracker<object>();
  assert.equal(tracker.openLifecycle(context), true);
  return { context, tracker };
}

async function committedFixture(
  f: Parameters<Parameters<typeof withLifecycleLedgerFixture>[0]>[0],
) {
  const ledger = await f.open();
  const empty = await ledger.initializeEmptyEpoch();
  const proof = await f.proof();
  await ledger.commit(empty.anchor.snapshotSha256, true, [baseline(await f.entry())]);
  return { ledger, proof, ...opened(f.root.rootId), owner: {} };
}

test('GC-04: restore reserves its one attempt before a caller-owned signal getter reenters', async () => {
  await withLifecycleLedgerFixture(async (f) => {
    const { ledger, proof, tracker, context, owner } = await committedFixture(f);
    const ordinary = {
      signal: new AbortController().signal,
      current: () => true,
      resolveNativeOwner: () => owner,
    };
    let nested: Promise<boolean> | undefined;
    const host = {
      ...ordinary,
      get signal() {
        nested ??= tracker.restoreCommittedLifecycle(context, ledger, f.reader, ordinary);
        return ordinary.signal;
      },
    };
    const pending = tracker.restoreCommittedLifecycle(context, ledger, f.reader, host);
    assert.ok(nested, 'reservation and getter must execute before the call returns');
    assert.equal(await nested, false);
    assert.equal(await pending, true);
    assert.equal(tracker.lifecycleState(context, owner, proof), 'existing');
  });
});

test('GC-04: restore validation getter failure rejects asynchronously and cannot replay the used attempt', async () => {
  await withLifecycleLedgerFixture(async (f) => {
    const ledger = await f.open();
    const { tracker, context } = opened(f.root.rootId);
    const ordinary = {
      signal: new AbortController().signal,
      current: () => true,
      resolveNativeOwner: () => ({}),
    };
    const broken = {
      ...ordinary,
      get signal(): AbortSignal {
        throw Error('synthetic getter failure');
      },
    };
    await assert.rejects(
      tracker.restoreCommittedLifecycle(context, ledger, f.reader, broken),
      /synthetic getter failure/,
    );
    assert.equal(
      await tracker.restoreCommittedLifecycle(context, ledger, f.reader, ordinary),
      false,
    );
    assert.equal(tracker.durableAuthorityActive(context), false);
  });
});

test('GC-04: retirement during observation request capture cannot produce stale evidence', async (t) => {
  await withLifecycleLedgerFixture(async (f) => {
    const { ledger, proof, tracker, context, owner } = await committedFixture(f);
    const host = {
      signal: new AbortController().signal,
      current: () => true,
      resolveNativeOwner: () => owner,
    };
    assert.equal(await tracker.restoreCommittedLifecycle(context, ledger, f.reader, host), true);
    const read = ledger.read.bind(ledger);
    let reads = 0;
    t.mock.method(ledger, 'read', async () => {
      reads++;
      return read();
    });
    const result = await tracker.observeCommittedLifecycle(context, ledger, f.reader, host, [
      {
        get sourceId() {
          tracker.retireExactLifecycle();
          return 'a.md';
        },
        expectedSha256: proof.version.sha256,
      },
    ]);
    assert.equal(result, null);
    assert.equal(reads, 0);
    assert.equal(tracker.durableAuthorityActive(context), false);
    assert.equal(tracker.exportCommittedLifecycleEvidence(context), null);
  });
});

test('GC-04: forged baseline preview does not consume, exact expired confirmation is one-shot', async () => {
  await withLifecycleLedgerFixture(async (f) => {
    const { tracker, context } = opened(f.root.rootId);
    const owner = {};
    const proof = await f.proof();
    const input = { complete: true, candidates: [{ owner, proof }] };
    const preview = tracker.previewInitialBaseline(context, input, 10, 20)!;
    assert.ok(preview);
    assert.equal(tracker.confirmInitialBaseline(context, { ...preview }, input, 15), false);
    assert.equal(tracker.confirmInitialBaseline(context, preview, input, 30), false);
    assert.equal(tracker.confirmInitialBaseline(context, preview, input, 15), false);
    assert.equal(tracker.lifecycleState(context, owner, proof), 'unresolved');
    const next = tracker.previewInitialBaseline(context, input, 40, 20)!;
    assert.ok(next);
    assert.equal(tracker.confirmInitialBaseline(context, next, input, 45), true);
    assert.equal(tracker.lifecycleState(context, owner, proof), 'existing');
  });
});
