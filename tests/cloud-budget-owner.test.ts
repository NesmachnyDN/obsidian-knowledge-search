import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical } from '../plugin/src/advanced/protocol';
import { PrivateKernelLock } from '../plugin/src/advanced/private-kernel-lock';
import { atomicFile } from '../plugin/src/standalone/generation-storage-primitives';
import { CloudBudgetOwner } from '../plugin/src/ai/cloud-budget-owner';
import { ProviderFailure } from '../plugin/src/ai/contracts';

const count = (requests: number, tokens: number, costMicros: number) => ({
  requests,
  tokens,
  costMicros,
});
const both = (value: ReturnType<typeof count>) => ({
  day: { ...value },
  month: { ...value },
});
const empty = () => both(count(0, 0, 0));
const demand = () => ({
  inputTokens: 3,
  outputTokens: 2,
  inputPriceMicrosPerMillion: 100000,
  outputPriceMicrosPerMillion: 400000,
});
const identity = {
  budgetId: 'a'.repeat(64),
  epoch: 'b'.repeat(64),
  currency: 'USD',
};
const stageName = '.stage-00000000-0000-4000-8000-000000000000';
const time = Date.UTC(2026, 0, 15, 23, 59);

function deny(p: Promise<unknown>, code: string) {
  return assert.rejects(p, (e) => e instanceof ProviderFailure && e.code === code);
}

async function fixture(t: TestContext, caps = both(count(2, 10, 4))) {
  const parent = await mkdtemp(join(tmpdir(), 'oks-budget-owner-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const protectedRoot = join(parent, 'vault');
  const directory = join(parent, 'budget');
  await mkdir(protectedRoot, { mode: 0o700 });
  await mkdir(directory, { mode: 0o700 });
  const current = join(directory, 'CURRENT');
  const config = { ...identity, protectedRoot, directory, limits: caps };
  const state = {
    ...identity,
    schemaVersion: 1,
    lastReservedAt: Date.now(),
    limits: caps,
    usage: empty(),
  };
  const seed = async (value: unknown = state) =>
    writeFile(current, canonical(value), { mode: 0o600 });
  const read = async () => JSON.parse(await readFile(current, 'utf8'));
  return { config, current, directory, protectedRoot, state, seed, read };
}

test('durable budget keeps both windows across owner recreation and unknown outcomes', async (t) => {
  t.mock.method(Date, 'now', () => time);
  const f = await fixture(t);
  await f.seed();
  const first = await new CloudBudgetOwner(f.config).reserve(demand());
  assert.deepEqual(first.next, both(count(1, 5, 2)));
  assert.equal(first.reservedAt, time);
  const second = await new CloudBudgetOwner(f.config).reserve(demand());
  assert.deepEqual(second.next, f.config.limits);
  assert.deepEqual((await f.read()).usage, f.config.limits);
  const bytes = await readFile(f.current);
  await deny(new CloudBudgetOwner(f.config).reserve(demand()), 'QUOTA_EXCEEDED');
  assert.deepEqual(await readFile(f.current), bytes);
  assert.ok(Object.isFrozen(second));
  assert.ok(Object.isFrozen(second.next.day));
});

test('same operator and epoch cannot apply different caps or overwrite committed usage', async (t) => {
  const f = await fixture(t);
  await f.seed();
  await new CloudBudgetOwner(f.config).reserve(demand());
  const changed = { ...f.config, limits: both(count(99, 99, 99)) };
  await deny(new CloudBudgetOwner(changed).reserve(demand()), 'NOT_READY');
  const state = await f.read();
  assert.deepEqual(state.usage, both(count(1, 5, 2)));
  assert.deepEqual(state.limits, f.config.limits);
});

test('UTC day/month rollover keeps prior month charges and denies clock rollback', async (t) => {
  let now = time;
  t.mock.method(Date, 'now', () => now);
  const f = await fixture(t, both(count(5, 25, 10)));
  await f.seed();
  const owner = new CloudBudgetOwner(f.config);
  await owner.reserve(demand());
  now = Date.UTC(2026, 0, 16, 0, 1);
  assert.deepEqual((await owner.reserve(demand())).next, {
    day: count(1, 5, 2),
    month: count(2, 10, 4),
  });
  now = Date.UTC(2026, 1, 1, 0, 0);
  assert.deepEqual((await owner.reserve(demand())).next, both(count(1, 5, 2)));
  const bytes = await readFile(f.current);
  now = time;
  await deny(owner.reserve(demand()), 'NOT_READY');
  assert.deepEqual(await readFile(f.current), bytes);
});

test('contending owner instances cannot both spend the final reservation', async (t) => {
  const f = await fixture(t, both(count(1, 5, 2)));
  await f.seed();
  const outcomes = await Promise.allSettled([
    new CloudBudgetOwner(f.config).reserve(demand()),
    new CloudBudgetOwner(f.config).reserve(demand()),
  ]);
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
  const refused = outcomes.find((r) => r.status === 'rejected');
  assert.ok(refused?.status === 'rejected');
  assert.ok(refused.reason instanceof ProviderFailure);
  assert.ok(['NOT_READY', 'QUOTA_EXCEEDED'].includes(refused.reason.code));
  await deny(new CloudBudgetOwner(f.config).reserve(demand()), 'QUOTA_EXCEEDED');
  assert.deepEqual((await f.read()).usage, f.config.limits);
});

test('missing, corrupt and foreign state never initialize or roll over to zero', async (t) => {
  t.mock.method(Date, 'now', () => time);
  const f = await fixture(t);
  const owner = new CloudBudgetOwner(f.config);
  await writeFile(join(f.directory, stageName), canonical(f.state), {
    mode: 0o600,
  });
  await deny(owner.reserve(demand()), 'NOT_READY');
  assert.ok(!(await readdir(f.directory)).includes('CURRENT'));
  const invalid = [
    { ...f.state, schemaVersion: 2 },
    { ...f.state, epoch: 'c'.repeat(64) },
    { ...f.state, budgetId: 'c'.repeat(64) },
    { ...f.state, currency: 'EUR' },
    { ...f.state, lastReservedAt: time + 1 },
    { ...f.state, lastReservedAt: -1 },
    {
      ...f.state,
      lastReservedAt: Date.UTC(2025, 11, 15),
      usage: both(count(3, 1, 0)),
    },
    {
      ...f.state,
      lastReservedAt: Date.UTC(2026, 0, 1),
      usage: { day: count(0, 0, 0), month: count(1, 1, 0) },
    },
    {
      ...f.state,
      lastReservedAt: Date.UTC(2025, 11, 15),
      usage: both(count(3, 15, 6)),
    },
    { ...f.state, unexpected: true },
    { ...f.state, usage: { ...empty(), unexpected: true } },
  ];
  for (const value of invalid) {
    await f.seed(value);
    const bytes = await readFile(f.current);
    await deny(owner.reserve(demand()), 'NOT_READY');
    assert.deepEqual(await readFile(f.current), bytes);
  }
  for (const invalidBytes of ['{}\n', canonical(f.state) + '\n', 'x'.repeat(2049)]) {
    await writeFile(f.current, invalidBytes);
    await deny(owner.reserve(demand()), 'NOT_READY');
    assert.equal(await readFile(f.current, 'utf8'), invalidBytes);
  }
});

test('persisted usage must fit the last reservation day and elapsed daily capacity', async (t) => {
  const prior = Date.UTC(2026, 1, 2);
  let now = prior;
  t.mock.method(Date, 'now', () => now);
  const f = await fixture(t, {
    day: count(2, 10, 4),
    month: count(20, 100, 40),
  });
  const owner = new CloudBudgetOwner(f.config);
  const third = Date.UTC(2026, 1, 3);
  const invalid = [
    { date: prior, day: count(0, 0, 0), month: count(1, 5, 2) },
    { date: prior, day: count(1, 5, 2), month: count(4, 8, 3) },
    { date: prior, day: count(1, 5, 2), month: count(2, 16, 3) },
    { date: prior, day: count(1, 5, 2), month: count(2, 10, 7) },
    // Two elapsed days, but only one earlier request can occupy them.
    { date: third, day: count(1, 5, 2), month: count(2, 25, 10) },
    { date: third, day: count(1, 5, 2), month: count(2, 16, 6) },
    { date: third, day: count(1, 5, 2), month: count(2, 15, 7) },
  ];
  for (const { date, ...usage } of invalid) {
    await f.seed({ ...f.state, lastReservedAt: date, usage });
    const bytes = await readFile(f.current);
    for (const next of [date, date + 86400000, Date.UTC(2026, 2, 1)]) {
      now = next;
      await deny(owner.reserve(demand()), 'NOT_READY');
      assert.deepEqual(await readFile(f.current), bytes);
    }
  }
  now = prior;
  await f.seed({ ...f.state, lastReservedAt: prior, usage: empty() });
  assert.deepEqual((await owner.reserve(demand())).next, both(count(1, 5, 2)));
  // Both elapsed days and earlier requests can be the binding limit.
  for (const [date, requests] of [
    [prior, 3],
    [third, 2],
  ] as const) {
    now = date;
    await f.seed({
      ...f.state,
      lastReservedAt: date,
      usage: { day: count(1, 5, 2), month: count(requests, 15, 6) },
    });
    assert.deepEqual((await owner.reserve(demand())).next, {
      day: count(2, 10, 4),
      month: count(requests + 1, 20, 8),
    });
  }
});

test('elapsed-day capacity uses exact arithmetic for large safe integer caps', async (t) => {
  const now = Date.UTC(2026, 1, 28);
  t.mock.method(Date, 'now', () => now);
  const maximum = Number.MAX_SAFE_INTEGER;
  const f = await fixture(t, both(count(maximum, maximum, maximum)));
  await f.seed({
    ...f.state,
    usage: { day: count(1, 1, 0), month: count(2, maximum - 5, maximum - 2) },
  });
  const result = await new CloudBudgetOwner(f.config).reserve(demand());
  assert.deepEqual(result.next.month, count(3, maximum, maximum));
});

test('crashed stage never overrides current; uncertain visible commit remains charged', async (t) => {
  const f = await fixture(t);
  await f.seed();
  const orphan = join(f.directory, stageName);
  await writeFile(orphan, canonical({ ...f.state, usage: both(count(2, 10, 4)) }), { mode: 0o600 });
  const first = await new CloudBudgetOwner(f.config).reserve(demand());
  assert.deepEqual(first.next, both(count(1, 5, 2)));
  assert.ok(!(await readdir(f.directory)).includes(stageName));
  const next = {
    ...f.state,
    lastReservedAt: first.reservedAt,
    usage: f.config.limits,
  };
  // Exercise the existing atomicFile uncertain-after-rename path with synthetic state.
  await assert.rejects(
    atomicFile(f.directory, 'CURRENT', Buffer.from(canonical(next)), undefined, () => {
      throw new Error('synthetic uncertainty');
    }),
  );
  await deny(new CloudBudgetOwner(f.config).reserve(demand()), 'QUOTA_EXCEEDED');
  assert.deepEqual((await f.read()).usage, f.config.limits);
});

test('unsafe file identity, permissions and lock contention fail closed', async (t) => {
  const f = await fixture(t);
  await f.seed();
  const owner = new CloudBudgetOwner(f.config);
  const lock = await PrivateKernelLock.acquire(f.directory, 'LOCK');
  try {
    await deny(owner.reserve(demand()), 'NOT_READY');
  } finally {
    await lock.close();
  }
  await chmod(f.current, 0o644);
  await deny(owner.reserve(demand()), 'NOT_READY');
  await chmod(f.current, 0o600);
  const other = join(f.protectedRoot, 'untouched');
  await link(f.current, other);
  await deny(owner.reserve(demand()), 'NOT_READY');
  await unlink(other);
  await unlink(f.current);
  await writeFile(other, canonical(f.state), { mode: 0o600 });
  await symlink(other, f.current);
  await deny(owner.reserve(demand()), 'NOT_READY');
  assert.equal(await readFile(other, 'utf8'), canonical(f.state));
  const inside = new CloudBudgetOwner({
    ...f.config,
    directory: join(f.protectedRoot, 'budget'),
  });
  await deny(inside.reserve(demand()), 'NOT_READY');
  assert.deepEqual(await readdir(f.protectedRoot), ['untouched']);
});

test('unknown or unsafe stage entries deny without mutation', async (t) => {
  const f = await fixture(t);
  await f.seed();
  const owner = new CloudBudgetOwner(f.config);
  const unknown = join(f.directory, 'unknown');
  await writeFile(unknown, 'synthetic', { mode: 0o600 });
  const bytes = await readFile(f.current);
  await deny(owner.reserve(demand()), 'NOT_READY');
  await unlink(unknown);
  for (const name of [
    '.stage-' + '-'.repeat(36),
    '.stage-' + '0'.repeat(36),
    '.stage-00000000-0000-0000-8000-000000000000',
    '.stage-00000000-0000-4000-0000-000000000000',
  ]) {
    const malformed = join(f.directory, name);
    await writeFile(malformed, 'unknown', { mode: 0o600 });
    await deny(owner.reserve(demand()), 'NOT_READY');
    assert.equal(await readFile(malformed, 'utf8'), 'unknown');
    assert.deepEqual(await readFile(f.current), bytes);
    await unlink(malformed);
  }
  const target = join(f.protectedRoot, 'untouched');
  await writeFile(target, 'synthetic', { mode: 0o600 });
  await symlink(target, join(f.directory, stageName));
  await deny(owner.reserve(demand()), 'NOT_READY');
  assert.deepEqual(await readFile(f.current), bytes);
  assert.equal(await readFile(target, 'utf8'), 'synthetic');
});

test('caps and demand snapshots cannot be mutated across asynchronous reservation', async (t) => {
  const f = await fixture(t);
  await f.seed();
  const owner = new CloudBudgetOwner(f.config);
  f.config.limits.day.requests = 0;
  const input = demand();
  const pending = owner.reserve(input);
  input.inputTokens = 9999;
  assert.deepEqual((await pending).next, both(count(1, 5, 2)));
  let reads = 0;
  const getter = Object.defineProperty(demand(), 'inputTokens', {
    enumerable: true,
    get() {
      reads++;
      return 1;
    },
  });
  await deny(owner.reserve(getter), 'CONFIG_INVALID');
  assert.equal(reads, 0);
});
