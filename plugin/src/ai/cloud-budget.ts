import { ProviderFailure } from './contracts';

export type BudgetCounter = Readonly<{
  requests: number;
  tokens: number;
  costMicros: number;
}>;

export type BudgetWindows = Readonly<{
  day: BudgetCounter;
  month: BudgetCounter;
}>;

export type BudgetDemand = Readonly<{
  inputTokens: number;
  outputTokens: number;
  inputPriceMicrosPerMillion: number;
  outputPriceMicrosPerMillion: number;
}>;

function checkedInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new ProviderFailure('CONFIG_INVALID');
  return value;
}

// Copy required own data fields; ordinary accessors and inherited fields are not snapshots.
function dataField(value: unknown, key: string): unknown {
  try {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor?.enumerable && Object.hasOwn(descriptor, 'value')) return descriptor.value;
    }
  } catch {
    // A malformed input must not expose arbitrary exception details.
  }
  throw new ProviderFailure('CONFIG_INVALID');
}

function counter(value: unknown): BudgetCounter {
  return Object.freeze({
    requests: checkedInteger(dataField(value, 'requests')),
    tokens: checkedInteger(dataField(value, 'tokens')),
    costMicros: checkedInteger(dataField(value, 'costMicros')),
  });
}

/** Capture inert, immutable caps or counter fields at an asynchronous boundary. */
export function snapshotBudgetWindows(value: unknown): BudgetWindows {
  return Object.freeze({
    day: counter(dataField(value, 'day')),
    month: counter(dataField(value, 'month')),
  });
}

export function snapshotBudgetDemand(value: unknown): BudgetDemand {
  const demand = Object.freeze({
    inputTokens: checkedInteger(dataField(value, 'inputTokens')),
    outputTokens: checkedInteger(dataField(value, 'outputTokens')),
    inputPriceMicrosPerMillion: checkedInteger(dataField(value, 'inputPriceMicrosPerMillion')),
    outputPriceMicrosPerMillion: checkedInteger(dataField(value, 'outputPriceMicrosPerMillion')),
  });
  if (demand.inputTokens === 0) throw new ProviderFailure('CONFIG_INVALID');
  return demand;
}

function boundedNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProviderFailure('QUOTA_EXCEEDED');
  return Number(value);
}

function chargeFor(demand: BudgetDemand): BudgetCounter {
  const input = BigInt(demand.inputTokens);
  const output = BigInt(demand.outputTokens);
  const inputPrice = BigInt(demand.inputPriceMicrosPerMillion);
  const outputPrice = BigInt(demand.outputPriceMicrosPerMillion);
  const costNumerator = input * inputPrice + output * outputPrice;
  return Object.freeze({
    requests: 1,
    tokens: boundedNumber(input + output),
    costMicros: boundedNumber((costNumerator + 999999n) / 1000000n),
  });
}

function fits(used: BudgetCounter, cap: BudgetCounter): boolean {
  return (
    used.requests <= cap.requests && used.tokens <= cap.tokens && used.costMicros <= cap.costMicros
  );
}

function validUsage(used: BudgetCounter): boolean {
  return (
    used.requests <= used.tokens &&
    (used.requests !== 0 || (used.tokens === 0 && used.costMicros === 0))
  );
}

function validateUsage({ day, month }: BudgetWindows): void {
  if (!fits(day, month) || !validUsage(day)) throw new ProviderFailure('CONFIG_INVALID');
  // The month is the sum of today's reservations and those from earlier days.
  // Both parts must be possible independently; this also implies valid month totals.
  if (
    !validUsage({
      requests: month.requests - day.requests,
      tokens: month.tokens - day.tokens,
      costMicros: month.costMicros - day.costMicros,
    })
  )
    throw new ProviderFailure('CONFIG_INVALID');
}

/** Validate committed usage before any period rollover can discard a window. */
export function snapshotBudgetUsage(value: unknown, fixedCaps?: BudgetWindows): BudgetWindows {
  const usage = snapshotBudgetWindows(value);
  validateUsage(usage);
  if (fixedCaps && (!fits(usage.day, fixedCaps.day) || !fits(usage.month, fixedCaps.month)))
    throw new ProviderFailure('CONFIG_INVALID');
  return usage;
}

function addWithin(used: BudgetCounter, charge: BudgetCounter, cap: BudgetCounter): BudgetCounter {
  if (
    used.requests > cap.requests - charge.requests ||
    used.tokens > cap.tokens - charge.tokens ||
    used.costMicros > cap.costMicros - charge.costMicros
  )
    throw new ProviderFailure('QUOTA_EXCEEDED');
  return Object.freeze({
    requests: used.requests + charge.requests,
    tokens: used.tokens + charge.tokens,
    costMicros: used.costMicros + charge.costMicros,
  });
}

/**
 * Pure preflight only. The trusted caller must atomically commit both windows
 * before dispatch. No refund, rollover, authority, persistence or network IO.
 */
export function reserveBudget(
  used: BudgetWindows,
  limits: BudgetWindows,
  demand: BudgetDemand,
): Readonly<{ charge: BudgetCounter; next: BudgetWindows }> {
  const prior = snapshotBudgetUsage(used);
  const caps = snapshotBudgetWindows(limits);
  const charge = chargeFor(snapshotBudgetDemand(demand));
  const day = addWithin(prior.day, charge, caps.day);
  const month = addWithin(prior.month, charge, caps.month);
  return Object.freeze({ charge, next: Object.freeze({ day, month }) });
}
