import assert from 'node:assert/strict';
import test from 'node:test';
import { BasicRequestOwner } from '../plugin/src/search/basic-request-owner';
import { RetirementPinLedger } from '../plugin/src/search/retirement-ledger';
import { RetirementPublication } from '../plugin/src/search/retirement-publication';
import { SharedRetirementTransaction } from '../plugin/src/search/shared-retirement-transaction';
import { SourceAuthority } from '../plugin/src/search/source-authority';
import type { EvidenceRole } from '../plugin/src/search/optional-evidence-contracts';
import type { UiState } from '../plugin/src/search/status';

function fixture() {
  const events: string[] = [];
  const basic = new BasicRequestOwner();
  const ledger = new RetirementPinLedger<EvidenceRole>();
  let transaction!: SharedRetirementTransaction;
  const source = new SourceAuthority(
    {
      engine: () => undefined,
      disposed: () => transaction.disposed,
      externalRetirementPending: () => ledger.sourceRunning,
      sourceRetirementRunning: () => ledger.running,
      authorityCurrent: () => true,
      captureAllowed: () => true,
      invalidate: () => {},
      markOverflow: () => ledger.markOverflow(),
      retireSealEffects: () => events.push('source-seal'),
      emit: () => {},
      failRetirement: () => {},
    },
    8,
  );
  const publication = new RetirementPublication({
    state: () => ({
      disposed: transaction.disposed,
      terminalReady: transaction.terminalRetired && !transaction.terminalRetirementBusy(),
      retirementRunning: ledger.running,
      sourceRetirementRunning: ledger.sourceRunning,
      basicRetirementPending: transaction.basicRetirementPending,
      sharedAuthorityFault: transaction.sharedAuthorityFault,
      notifying: false,
    }),
    revokeSharedAuthority: () => events.push('host-hook'),
    reservePublication: () => events.push('reserve-hook'),
    recoverFromHookFailure: () => assert.fail('unexpected hook failure'),
    clearSharedHookFault: () => ledger.clearSharedHookFault(),
    drainNotifications: () => events.push('notify'),
    failRetirement: () => transaction.failRetirement(),
  });
  let afterDrain = () => {};
  let state: UiState | undefined;
  transaction = new SharedRetirementTransaction(basic, source, ledger, publication, {
    deliveringLifecycle: () => false,
    hasLifecyclePending: () => false,
    notifying: () => false,
    clearHistory: () => events.push('history'),
    revokeLocalPreview: () => events.push('local-preview'),
    publishState: (value) => {
      state = value;
      events.push('state:' + value.message);
    },
    revokeGraph: () => events.push('graph'),
    revokeScoped: () => events.push('scoped'),
    cutEvidence: () => events.push('evidence-cut'),
    drain: () => {
      events.push('abort-wave');
      afterDrain();
    },
    releaseRetiredScoped: () => events.push('release-scoped'),
    revokeProfile: () => events.push('profile'),
    clearSessions: () => events.push('sessions'),
    sealCredential: () => events.push('credential'),
    detachEngine: () => events.push('detach'),
    clearPreviews: () => events.push('previews'),
    clearEvidenceObservers: () => events.push('evidence-observers'),
  });
  return {
    events,
    basic,
    source,
    publication,
    transaction,
    state: () => state,
    onDrain: (callback: () => void) => {
      afterDrain = callback;
    },
  };
}

test('GC-01: nested shared reset cannot overwrite successor after old physical wave', () => {
  const f = fixture();
  f.onDrain(() => {
    f.onDrain(() => {});
    assert.equal(f.basic.currentRevision, 1);
    assert.equal(f.publication.sharedResetDepth, 1);
    f.transaction.resetSharedState({ phase: 'idle', message: 'nested', response: null });
  });
  const first = f.transaction.resetSharedState(
    { phase: 'searching', message: 'first', response: null },
    (revision) => {
      assert.equal(revision, 1);
      f.events.push('reserve-job');
    },
    true,
  );
  assert.equal(first, 1);
  assert.equal(f.transaction.ownsRevision(first), false);
  assert.equal(f.basic.currentRevision, 2);
  assert.equal(f.state()?.message, 'nested');
  assert.equal(f.publication.sharedResetDepth, 0);
  assert.deepEqual(f.events.slice(0, 7), [
    'history',
    'local-preview',
    'state:first',
    'graph',
    'reserve-job',
    'scoped',
    'evidence-cut',
  ]);
  assert.equal(f.events[7], 'abort-wave');
});

test('GC-01: terminal logical seal is idempotent and strictly precedes abort and publication', () => {
  const f = fixture();
  const seal = f.source.capture()!;
  assert.equal(seal.retired, false);
  f.transaction.sealTerminal();
  f.transaction.sealTerminal();
  assert.equal(seal.retired, true);
  assert.equal(f.transaction.disposed, true);
  assert.equal(f.transaction.terminalRetired, false);
  assert.equal(f.transaction.terminalPublicationBlocked(), true);
  assert.deepEqual(
    f.events.filter((event) => !event.startsWith('state:')),
    [
      'source-seal',
      'sessions',
      'credential',
      'graph',
      'scoped',
      'detach',
      'previews',
      'evidence-observers',
      'profile',
    ],
  );
  f.events.length = 0;
  f.transaction.dispose();
  f.transaction.dispose();
  assert.equal(f.transaction.terminalRetired, true);
  assert.deepEqual(f.events, ['reserve-hook', 'evidence-cut', 'abort-wave', 'host-hook', 'notify']);
});
