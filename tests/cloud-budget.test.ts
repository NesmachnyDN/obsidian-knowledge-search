import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  reserveBudget,
  type BudgetCounter,
  type BudgetDemand,
} from '../plugin/src/ai/cloud-budget';
import { ProviderFailure } from '../plugin/src/ai/contracts';

const count = (requests: number, tokens: number, costMicros: number): BudgetCounter => ({
  requests,
  tokens,
  costMicros,
});
const both = (value: BudgetCounter) => ({ day: value, month: value });
const empty = both(count(0, 0, 0));
const demand: BudgetDemand = {
  inputTokens: 3,
  outputTokens: 2,
  inputPriceMicrosPerMillion: 100000,
  outputPriceMicrosPerMillion: 400000,
};

function denied(fn: () => unknown, code: string): void {
  assert.throws(fn, (error) => error instanceof ProviderFailure && error.code === code);
}

test('budget preflight rounds aggregate cost upward and allows exact caps', () => {
  const cap = both(count(1, 5, 2));
  const result = reserveBudget(empty, cap, demand);
  assert.deepEqual(result, { charge: cap.day, next: cap });
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.charge), true);
  assert.equal(Object.isFrozen(result.next), true);
  assert.equal(Object.isFrozen(result.next.day), true);
  assert.equal(Object.isFrozen(result.next.month), true);
  assert.deepEqual(empty, both(count(0, 0, 0)));
});

test('each daily and monthly cap independently denies without mutation', () => {
  const used = { day: count(1, 5, 2), month: count(2, 10, 4) };
  const expected = { day: count(2, 10, 4), month: count(3, 15, 6) };
  for (const window of ['day', 'month'] as const) {
    for (const field of ['requests', 'tokens', 'costMicros'] as const) {
      const limits = {
        ...expected,
        [window]: { ...expected[window], [field]: expected[window][field] - 1 },
      };
      denied(() => reserveBudget(used, limits, demand), 'QUOTA_EXCEEDED');
      assert.deepEqual(used, { day: count(1, 5, 2), month: count(2, 10, 4) });
    }
  }
  assert.deepEqual(reserveBudget(used, expected, demand).next, expected);
});

test('unknown outcome keeps full charge when subsequent reservation uses committed counters', () => {
  const caps = both(count(2, 10, 4));
  const first = reserveBudget(empty, caps, demand);
  const second = reserveBudget(first.next, caps, demand);
  assert.deepEqual(second.next, caps);
  denied(() => reserveBudget(second.next, caps, demand), 'QUOTA_EXCEEDED');
  assert.deepEqual(first.next, both(count(1, 5, 2)));
});

test('explicit free price is allowed but does not bypass request or token caps', () => {
  const free = {
    ...demand,
    inputPriceMicrosPerMillion: 0,
    outputPriceMicrosPerMillion: 0,
  };
  assert.deepEqual(reserveBudget(empty, both(count(1, 5, 0)), free).charge, count(1, 5, 0));
  denied(() => reserveBudget(empty, both(count(0, 5, 0)), free), 'QUOTA_EXCEEDED');
  denied(() => reserveBudget(empty, both(count(1, 4, 0)), free), 'QUOTA_EXCEEDED');
});

test('malformed demand and usage/caps fail closed', () => {
  const caps = both(count(10, 100, 100));
  for (const key of Object.keys(demand) as (keyof BudgetDemand)[]) {
    for (const bad of [-1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '1', undefined]) {
      denied(() => reserveBudget(empty, caps, { ...demand, [key]: bad }), 'CONFIG_INVALID');
    }
  }
  denied(() => reserveBudget(empty, caps, { ...demand, inputTokens: 0 }), 'CONFIG_INVALID');
  for (const field of ['requests', 'tokens', 'costMicros'] as const) {
    const bad = both({ ...count(0, 0, 0), [field]: -1 });
    denied(() => reserveBudget(bad, caps, demand), 'CONFIG_INVALID');
    denied(() => reserveBudget(empty, bad, demand), 'CONFIG_INVALID');
    const inconsistent = { ...empty, day: { ...empty.day, [field]: 1 } };
    denied(() => reserveBudget(inconsistent, caps, demand), 'CONFIG_INVALID');
  }
  denied(() => reserveBudget(null as never, caps, demand), 'CONFIG_INVALID');
  denied(() => reserveBudget(empty, {} as never, demand), 'CONFIG_INVALID');
  denied(() => reserveBudget(empty, caps, null as never), 'CONFIG_INVALID');
});

test('safe integer edge and overflow never round down or wrap', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const caps = both(count(max, max, max));
  const large = {
    ...demand,
    inputTokens: max,
    outputTokens: 0,
    inputPriceMicrosPerMillion: 1000000,
  };
  assert.deepEqual(reserveBudget(empty, caps, large).charge, count(1, max, max));
  denied(() => reserveBudget(empty, caps, { ...large, outputTokens: 1 }), 'QUOTA_EXCEEDED');
  denied(
    () =>
      reserveBudget(empty, caps, {
        ...large,
        inputPriceMicrosPerMillion: 1000001,
      }),
    'QUOTA_EXCEEDED',
  );
  denied(() => reserveBudget(both(count(max, max, 0)), caps, demand), 'QUOTA_EXCEEDED');
  denied(() => reserveBudget(both(count(1, max, 0)), caps, demand), 'QUOTA_EXCEEDED');
  denied(() => reserveBudget(both(count(1, 1000000, max)), caps, demand), 'QUOTA_EXCEEDED');
});

test('accumulated usage and prior-days delta must be possible reservation totals', () => {
  const caps = both(count(100, 100, 100));
  const impossible = [count(5, 0, 0), count(0, 9, 0), count(0, 0, 3), count(2, 1, 0)];
  for (const bad of impossible) {
    denied(() => reserveBudget(both(bad), caps, demand), 'CONFIG_INVALID');
    denied(() => reserveBudget({ day: empty.day, month: bad }, caps, demand), 'CONFIG_INVALID');
    const used = {
      day: count(1, 10, 4),
      month: count(1 + bad.requests, 10 + bad.tokens, 4 + bad.costMicros),
    };
    denied(() => reserveBudget(used, caps, demand), 'CONFIG_INVALID');
  }
  // Individually plausible counters can still have an impossible difference.
  denied(
    () => reserveBudget({ day: count(1, 1, 0), month: count(1, 2, 1) }, caps, demand),
    'CONFIG_INVALID',
  );
});

test('sequential reservations preserve valid totals across synthetic period snapshots', () => {
  const caps = both(count(100, 1000, 1000));
  const free = {
    ...demand,
    inputPriceMicrosPerMillion: 0,
    outputPriceMicrosPerMillion: 0,
  };
  let used = empty;
  for (let day = 0; day < 3; day++) {
    // Period selection belongs to the future owner; simulate a new day in the same month.
    used = { day: empty.day, month: used.month };
    for (let i = 0; i < 10; i++) {
      const before = used;
      const result = reserveBudget(before, caps, i % 2 === 0 ? free : demand);
      assert.deepEqual(result.next.day, count(i + 1, 5 * (i + 1), 2 * Math.floor((i + 1) / 2)));
      assert.deepEqual(
        result.next.month,
        count(10 * day + i + 1, 50 * day + 5 * (i + 1), 10 * day + 2 * Math.floor((i + 1) / 2)),
      );
      used = result.next;
    }
  }
  assert.deepEqual(used, { day: count(10, 50, 10), month: count(30, 150, 30) });
  // Caps are independent bounds, not accumulated usage.
  const independent = { day: count(9, 5, 0), month: count(1, 50, 100) };
  assert.deepEqual(reserveBudget(empty, independent, free).charge, count(1, 5, 0));
});

test('required budget fields are inert own data, never ordinary getters', () => {
  const caps = both(count(100, 100, 100));
  let reads = 0;
  const getter = (value: object, key: string) =>
    Object.defineProperty({ ...value }, key, {
      enumerable: true,
      get() {
        reads++;
        throw new Error('synthetic getter');
      },
    });
  const targets = [
    () => reserveBudget(getter(empty, 'day') as typeof empty, caps, demand),
    () => reserveBudget(empty, getter(caps, 'month') as typeof caps, demand),
    () =>
      reserveBudget(
        {
          day: getter(empty.day, 'tokens') as BudgetCounter,
          month: empty.month,
        },
        caps,
        demand,
      ),
    () =>
      reserveBudget(
        empty,
        {
          day: caps.day,
          month: getter(caps.month, 'costMicros') as BudgetCounter,
        },
        demand,
      ),
    () => reserveBudget(empty, caps, getter(demand, 'inputTokens') as BudgetDemand),
  ];
  for (const run of targets) denied(run, 'CONFIG_INVALID');
  assert.equal(reads, 0);
  denied(() => reserveBudget(empty, caps, Object.create(demand)), 'CONFIG_INVALID');
  denied(() => reserveBudget(Object.create(empty), caps, demand), 'CONFIG_INVALID');
  denied(() => reserveBudget(empty, caps, Object.assign([], demand)), 'CONFIG_INVALID');
  const malformed = new Proxy(demand, {
    getOwnPropertyDescriptor() {
      throw new Error('synthetic descriptor failure');
    },
  });
  denied(() => reserveBudget(empty, caps, malformed), 'CONFIG_INVALID');
  assert.deepEqual(
    reserveBudget(empty, caps, Object.assign(Object.create(null), demand)).charge,
    count(1, 5, 2),
  );
});
