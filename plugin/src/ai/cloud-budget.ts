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

function counter(value: BudgetCounter): BudgetCounter {
  if (!value || typeof value !== 'object') throw new ProviderFailure('CONFIG_INVALID');
  return {
    requests: checkedInteger(value.requests),
    tokens: checkedInteger(value.tokens),
    costMicros: checkedInteger(value.costMicros),
  };
}

function windows(value: BudgetWindows): BudgetWindows {
  if (!value || typeof value !== 'object') throw new ProviderFailure('CONFIG_INVALID');
  return { day: counter(value.day), month: counter(value.month) };
}

function boundedNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProviderFailure('QUOTA_EXCEEDED');
  return Number(value);
}

function chargeFor(demand: BudgetDemand): BudgetCounter {
  if (!demand || typeof demand !== 'object') throw new ProviderFailure('CONFIG_INVALID');
  const input = BigInt(checkedInteger(demand.inputTokens));
  const output = BigInt(checkedInteger(demand.outputTokens));
  const inputPrice = BigInt(checkedInteger(demand.inputPriceMicrosPerMillion));
  const outputPrice = BigInt(checkedInteger(demand.outputPriceMicrosPerMillion));
  if (input === 0n) throw new ProviderFailure('CONFIG_INVALID');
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
  const prior = windows(used);
  const caps = windows(limits);
  if (!fits(prior.day, prior.month)) throw new ProviderFailure('CONFIG_INVALID');
  const charge = chargeFor(demand);
  const day = addWithin(prior.day, charge, caps.day);
  const month = addWithin(prior.month, charge, caps.month);
  return Object.freeze({ charge, next: Object.freeze({ day, month }) });
}
