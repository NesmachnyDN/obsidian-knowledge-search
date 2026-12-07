import { lstat, opendir, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { withPrivateDerivedDirectory } from '../advanced/private-directory';
import { PrivateKernelLock } from '../advanced/private-kernel-lock';
import { canonical } from '../advanced/protocol';
import { parseCanonical, strictFile } from '../advanced/storage';
import { isDigest, isRecord } from '../standalone/source-contracts';
import { atomicFile, isAtomicFileStageName } from '../standalone/generation-storage-primitives';
import {
  reserveBudget,
  snapshotBudgetDemand,
  snapshotBudgetUsage,
  snapshotBudgetWindows,
  type BudgetDemand,
  type BudgetWindows,
} from './cloud-budget';
import { ProviderFailure } from './contracts';

const CURRENT = 'CURRENT';
const LOCK = 'LOCK';
const MAX_STATE_BYTES = 2048;
const MAX_ENTRIES = 10;
const MAX_UTC_MS = 253402300799999;
const ZERO = Object.freeze({ requests: 0, tokens: 0, costMicros: 0 });

type BudgetIdentity = Readonly<{
  budgetId: string;
  epoch: string;
  currency: string;
}>;
type BudgetState = BudgetIdentity &
  Readonly<{
    schemaVersion: 1;
    lastReservedAt: number;
    limits: BudgetWindows;
    usage: BudgetWindows;
  }>;
type OwnerConfig = BudgetIdentity &
  Readonly<{ directory: string; protectedRoot: string; limits: BudgetWindows }>;

const unavailable = (): never => {
  throw new ProviderFailure('NOT_READY');
};

function utcDate(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_UTC_MS)
    return unavailable();
  return new Date(value).toISOString().slice(0, 10);
}

function validateCalendarUsage(day: string, usage: BudgetWindows, limits: BudgetWindows): void {
  // Provisioned zero state has no historical debits. Once a reservation is
  // committed, its UTC day contains at least that reservation.
  if (usage.day.requests === 0 && usage.month.requests !== 0) return unavailable();
  const elapsedDays = BigInt(day.slice(8, 10)) - 1n;
  const earlierRequests = BigInt(usage.month.requests) - BigInt(usage.day.requests);
  // Every earlier day with usage must contain at least one reservation.
  const occupiedDays = earlierRequests < elapsedDays ? earlierRequests : elapsedDays;
  for (const key of ['requests', 'tokens', 'costMicros'] as const) {
    const earlier = BigInt(usage.month[key]) - BigInt(usage.day[key]);
    if (earlier > occupiedDays * BigInt(limits.day[key])) return unavailable();
  }
}

function decodeState(bytes: Buffer, identity: BudgetIdentity, limits: BudgetWindows): BudgetState {
  try {
    const value = parseCanonical(bytes);
    if (
      !isRecord(value) ||
      value.schemaVersion !== 1 ||
      value.budgetId !== identity.budgetId ||
      value.epoch !== identity.epoch ||
      value.currency !== identity.currency ||
      typeof value.lastReservedAt !== 'number'
    )
      return unavailable();
    const day = utcDate(value.lastReservedAt);
    const usage = snapshotBudgetUsage(value.usage, limits);
    validateCalendarUsage(day, usage, limits);
    const state: BudgetState = {
      ...identity,
      schemaVersion: 1,
      lastReservedAt: value.lastReservedAt,
      limits,
      usage,
    };
    if (!bytes.equals(Buffer.from(canonical(state)))) return unavailable();
    return state;
  } catch {
    return unavailable();
  }
}

function currentUsage(state: BudgetState, now: number): BudgetWindows {
  const oldDay = utcDate(state.lastReservedAt),
    newDay = utcDate(now);
  if (now < state.lastReservedAt) return unavailable();
  if (newDay === oldDay) return state.usage;
  return {
    day: ZERO,
    month: newDay.slice(0, 7) === oldDay.slice(0, 7) ? state.usage.month : ZERO,
  };
}

/** A crashed staging write is never committed state. Only remove validated
 * private files of the existing atomicFile staging-name format. */
async function cleanStages(dir: string, uid: number): Promise<void> {
  const stages: string[] = [];
  let count = 0;
  for await (const entry of await opendir(dir)) {
    if (++count > MAX_ENTRIES) return unavailable();
    if (entry.name === CURRENT || entry.name === LOCK) continue;
    if (!isAtomicFileStageName(entry.name)) return unavailable();
    const path = join(dir, entry.name);
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== uid || (info.mode & 0o077) !== 0)
      return unavailable();
    stages.push(path);
  }
  for (const stage of stages) await unlink(stage);
}

/** Host-private counter owner, not a grant issuer or transport. Configuration
 * and clock belong to the trusted host; no production caller/provisioner yet. */
export class CloudBudgetOwner {
  readonly #identity: BudgetIdentity;
  readonly #directory: string;
  readonly #protectedRoot: string;
  readonly #limits: BudgetWindows;

  constructor(config: OwnerConfig) {
    if (!isRecord(config)) throw new ProviderFailure('CONFIG_INVALID');
    const { budgetId, epoch, currency, directory, protectedRoot, limits } = config;
    if (
      !isDigest(budgetId) ||
      !isDigest(epoch) ||
      typeof currency !== 'string' ||
      !/^[A-Z]{3}$/.test(currency) ||
      typeof directory !== 'string' ||
      typeof protectedRoot !== 'string' ||
      protectedRoot === '/' ||
      !isAbsolute(directory) ||
      !isAbsolute(protectedRoot) ||
      resolve(directory) !== directory ||
      resolve(protectedRoot) !== protectedRoot
    )
      throw new ProviderFailure('CONFIG_INVALID');
    this.#identity = Object.freeze({ budgetId, epoch, currency });
    this.#directory = directory;
    this.#protectedRoot = protectedRoot;
    this.#limits = snapshotBudgetWindows(limits);
    Object.freeze(this);
  }

  async reserve(demand: BudgetDemand) {
    const captured = snapshotBudgetDemand(demand);
    try {
      return await withPrivateDerivedDirectory(
        this.#directory,
        this.#protectedRoot,
        (dir) => this.#reserveLocked(dir, captured),
        true,
      );
    } catch (error) {
      if (error instanceof ProviderFailure) throw error;
      return unavailable();
    }
  }

  async #assertCurrent(dir: string, lock: PrivateKernelLock): Promise<void> {
    await lock.assertCurrent(dir);
    if ((await realpath(dir)) !== this.#directory) return unavailable();
  }

  async #reserveLocked(dir: string, demand: BudgetDemand) {
    const uid = process.getuid?.();
    if (uid === undefined) return unavailable();
    const lock = await PrivateKernelLock.acquire(dir, LOCK);
    try {
      await this.#assertCurrent(dir, lock);
      const state = decodeState(
        await strictFile(join(dir, CURRENT), MAX_STATE_BYTES, uid),
        this.#identity,
        this.#limits,
      );
      await cleanStages(dir, uid);
      const now = Date.now();
      const result = reserveBudget(currentUsage(state, now), this.#limits, demand);
      const next: BudgetState = {
        ...state,
        lastReservedAt: now,
        usage: result.next,
      };
      await this.#assertCurrent(dir, lock);
      await atomicFile(dir, CURRENT, Buffer.from(canonical(next)));
      await this.#assertCurrent(dir, lock);
      return Object.freeze({ ...result, reservedAt: now });
    } finally {
      await lock.close();
    }
  }
}
