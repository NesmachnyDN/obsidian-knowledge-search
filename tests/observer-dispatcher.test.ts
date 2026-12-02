import assert from 'node:assert/strict';
import test from 'node:test';
import { ObserverDispatcher } from '../plugin/src/search/observer-dispatcher';

function harness() {
  let disposed = false,
    revision = 1,
    previewReading = false,
    canStartDrain = true,
    canContinueDrain = true;
  const events: string[] = [],
    warnings: string[] = [];
  let dispatcher!: ObserverDispatcher;
  dispatcher = new ObserverDispatcher({
    disposed: () => disposed,
    revision: () => revision,
    canStartDrain: () => canStartDrain,
    canContinueDrain: () => canContinueDrain,
    previewReading: () => previewReading,
    lifecycleCurrent: (candidate, final) => candidate === revision && final === disposed,
    evidenceCurrent: (candidate) => candidate === revision && !disposed,
    refreshPolicyPreviews: () => events.push('refresh'),
    reportRejected: (reason) => warnings.push(`rejected:${reason}`),
    reportQuarantined: (reason) => warnings.push(`quarantined:${reason}`),
    settled: () => events.push('settled'),
    pump: () => events.push('pump'),
  });
  return {
    dispatcher,
    events,
    warnings,
    setPreviewReading: (value: boolean) => {
      previewReading = value;
    },
    setDrainPermission: (start: boolean, continueDrain = start) => {
      canStartDrain = start;
      canContinueDrain = continueDrain;
    },
    dispose: () => {
      disposed = true;
    },
    nextRevision: () => {
      revision++;
    },
  };
}

test('GC-01(a): lifecycle reentry queues a later wave before evidence and preserves snapshots', () => {
  const h = harness();
  let first = true;
  h.dispatcher.subscribe(
    'lifecycle',
    () => {
      h.events.push('lifecycle-a');
      if (first) {
        first = false;
        h.dispatcher.subscribe('evidence', () => h.events.push('evidence-late'), false);
        h.dispatcher.emitEvidence();
      }
    },
    false,
  );
  h.dispatcher.subscribe('lifecycle', () => h.events.push('lifecycle-b'), false);
  h.dispatcher.queueLifecycle();
  h.dispatcher.drain();
  assert.deepEqual(h.events, [
    'refresh',
    'lifecycle-a',
    'refresh',
    'lifecycle-b',
    'refresh',
    'evidence-late',
    'settled',
    'pump',
  ]);
});

test('GC-01(a): retirement gates retain a pending lifecycle snapshot until its exact drain is allowed', () => {
  const h = harness();
  h.dispatcher.subscribe('lifecycle', () => h.events.push('lifecycle'), false);
  h.dispatcher.queueLifecycle();
  h.setDrainPermission(false);
  h.dispatcher.drain();
  assert.deepEqual(h.events, []);

  h.setDrainPermission(true, false);
  h.dispatcher.drain();
  assert.deepEqual(h.events, ['settled', 'pump']);

  h.setDrainPermission(true);
  h.dispatcher.drain();
  assert.deepEqual(h.events, ['settled', 'pump', 'refresh', 'lifecycle', 'settled', 'pump']);
});

test('GC-01(a): exception quarantine and preview deferral reject unsafe delivery deterministically', async () => {
  const h = harness();
  const broken = () => {
    throw Error('synthetic observer fault');
  };
  h.dispatcher.subscribe('evidence', broken, false);
  h.dispatcher.emitEvidence();
  h.dispatcher.subscribe('evidence', broken, false);
  assert.deepEqual(h.warnings, ['quarantined:exception', 'rejected:quarantined']);

  h.setPreviewReading(true);
  h.dispatcher.subscribe('evidence', () => h.events.push('deferred'), false);
  h.dispatcher.emitEvidence();
  assert.equal(h.events.includes('deferred'), false);
  h.setPreviewReading(false);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  assert.deepEqual(h.events, [
    'refresh',
    'settled',
    'pump',
    'refresh',
    'deferred',
    'settled',
    'pump',
  ]);
});
