import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RetirementPinLedger, type RetirementPin } from '../plugin/src/search/retirement-ledger';

test('GC-01(b): pin ledger retains a failed owner through terminal retry and never retries a running pin', () => {
  const ledger = new RetirementPinLedger<'reranking'>();
  const owner = new AbortController();
  let attempts = 0;
  const pin: RetirementPin<'reranking'> = {
    kind: 'evidence',
    revision: 1,
    owner,
    attempted: false,
    run: () => {
      attempts++;
      if (attempts === 1) throw Error('synthetic abort failure');
      owner.abort();
    },
  };

  assert.equal(ledger.enqueue(pin), true);
  pin.run = () => assert.fail('the ledger must retain its own callback');
  pin.attempted = true;
  pin.failed = false;
  const retained = ledger.executeNext(0, 0, 0, 1, () => true)?.pin;
  assert.ok(retained?.failed);
  assert.equal(ledger.obligations.includes(retained), true);

  ledger.prepareTerminal();
  assert.equal(retained.attempted, false, 'terminal disposal restores the one existing pin retry');
  assert.equal(ledger.executeNext(0, 0, 0, 1, () => true)?.succeeded, true);
  assert.equal(owner.signal.aborted, true);
  assert.equal(ledger.obligations.includes(retained), false);
  assert.equal(attempts, 2);
});

test('GC-01(b): inspection is immutable and no unchecked pin can execute', () => {
  const ledger = new RetirementPinLedger();
  let attempts = 0;
  const pin: RetirementPin = {
    kind: 'source',
    revision: 1,
    attempted: false,
    run: () => {
      attempts++;
    },
  };

  assert.equal(ledger.enqueue(pin), true);
  const inspection = ledger.obligations[0]!;
  assert.equal(Object.isFrozen(ledger.obligations), true);
  assert.equal(Object.isFrozen(inspection), true);
  assert.throws(() => {
    (inspection as { attempted: boolean }).attempted = true;
  }, TypeError);
  assert.throws(() => {
    (ledger.obligations as unknown as RetirementPin[]).push(pin);
  }, TypeError);
  assert.equal((ledger as unknown as { execute?: unknown }).execute, undefined);
  assert.equal(ledger.executeNext(1, 0, 0, 0, () => true)?.succeeded, true);
  assert.equal(attempts, 1);
});

test('GC-01(b): source overflow is latched without discarding an existing pin', () => {
  const ledger = new RetirementPinLedger();
  const pin = {
    kind: 'source' as const,
    revision: 1,
    attempted: false,
    run: () => {},
  };
  assert.equal(ledger.enqueue(pin), true);
  assert.equal(ledger.sourceCapacityReached(1), true);
  ledger.markOverflow();
  assert.equal(ledger.overflow, true);
  assert.equal(ledger.obligations.length, 1);
  assert.equal(ledger.obligations[0]?.kind, pin.kind);
  assert.equal(ledger.obligations[0]?.revision, pin.revision);
});
