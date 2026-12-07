import { isRecord } from '../standalone/contracts';
import {
  ProviderFailure,
  type ProviderConfig,
  type EmbeddingSpace,
  type AuthorizedCandidates,
} from './contracts';
import { checkedCandidates, checkedJsonBody } from './loopback-json';
import { checkedVector } from './embedding-space';
import { parsePreference, validOrigin } from './config';

export type EmbeddingPurpose = 'query' | 'document';
export const MAX_EMBEDDING_BATCH = 8;
/** Same role-specific payload for offline preflight and actual HTTP. */
export function embeddingPayload(
  config: ProviderConfig,
  purpose: EmbeddingPurpose,
  input: AuthorizedCandidates,
  wireModel: string,
) {
  if (purpose !== 'query' && purpose !== 'document') throw new ProviderFailure('CONFIG_INVALID');
  let texts: string[];
  if (purpose === 'query') {
    if (
      input.passages.length !== 0 ||
      typeof input.query !== 'string' ||
      !input.query.trim() ||
      input.query.includes('\0') ||
      Buffer.from(input.query, 'utf8').toString('utf8') !== input.query ||
      Buffer.byteLength(input.query) > config.limits.maxInputBytes
    )
      throw new ProviderFailure('LIMIT_EXCEEDED');
    texts = [input.query];
  } else {
    if (input.passages.length > MAX_EMBEDDING_BATCH) throw new ProviderFailure('LIMIT_EXCEEDED');
    texts = checkedCandidates(config, input);
  }
  return { model: wireModel, input: texts, encoding_format: 'float' };
}
/** Validate the exact wire model and full ordinal vector sequence. */
export function decodeEmbeddingVectors(
  reply: unknown,
  model: string,
  count: number,
  space: Pick<EmbeddingSpace, 'dimension'>,
): number[][] {
  if (!isRecord(reply) || typeof reply.model !== 'string')
    throw new ProviderFailure('INVALID_RESPONSE');
  if (reply.model !== model) throw new ProviderFailure('MODEL_MISMATCH');
  if (!Array.isArray(reply.data) || reply.data.length !== count)
    throw new ProviderFailure('INVALID_RESPONSE');
  const vectors = new Map<number, number[]>();
  for (const item of reply.data) {
    if (
      !isRecord(item) ||
      item.object !== 'embedding' ||
      typeof item.index !== 'number' ||
      !Number.isSafeInteger(item.index) ||
      item.index < 0 ||
      item.index >= count ||
      vectors.has(item.index)
    )
      throw new ProviderFailure('INVALID_RESPONSE');
    vectors.set(item.index, checkedVector(item.embedding, space));
  }
  return Array.from({ length: count }, (_, i) => vectors.get(i)!);
}

export const SYNTHETIC_EMBEDDING_CHECK = 'OKS connection check';

type CloudProbePolicy = Readonly<{
  allowedOrigin: string;
  route: string;
  maxObservedPromptTokens: number;
  maxPromptPrice: number;
}>;

function validateProbePolicy(value: CloudProbePolicy): void {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    !validOrigin(value.allowedOrigin, 'cloud') ||
    typeof value.route !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$(?![\s\S])/.test(value.route) ||
    !Number.isSafeInteger(value.maxObservedPromptTokens) ||
    value.maxObservedPromptTokens < 1 ||
    value.maxObservedPromptTokens > 8192 ||
    !Number.isFinite(value.maxPromptPrice) ||
    value.maxPromptPrice < 0
  )
    throw new ProviderFailure('CONFIG_INVALID');
}

function observedPromptTokens(reply: unknown, maximum: number): number {
  if (!isRecord(reply) || reply.object !== 'list' || !isRecord(reply.usage))
    throw new ProviderFailure('INVALID_RESPONSE');
  const usage = reply.usage;
  const tokens = usage.prompt_tokens;
  if (
    typeof tokens !== 'number' ||
    !Number.isSafeInteger(tokens) ||
    tokens < 1 ||
    tokens > maximum ||
    usage.total_tokens !== tokens ||
    (usage.completion_tokens !== undefined && usage.completion_tokens !== 0)
  )
    throw new ProviderFailure('INVALID_RESPONSE');
  return tokens;
}

/** Pure candidate for a fixed synthetic check. No transport, credentials,
 * source input, permission, attested revision or reusable embedding space. */
export function prepareCloudEmbeddingProbe(
  value: ProviderConfig,
  dimension: number,
  policy: CloudProbePolicy,
) {
  const config = parsePreference(value);
  if (
    config.state !== 'configured' ||
    !Number.isSafeInteger(dimension) ||
    dimension < 1 ||
    dimension > 4096
  )
    throw new ProviderFailure('CONFIG_INVALID');
  validateProbePolicy(policy);
  if (config.transport !== 'cloud' || config.origin !== policy.allowedOrigin)
    throw new ProviderFailure('ENDPOINT_DENIED');
  const model = config.identity.model;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$(?![\s\S])/.test(model))
    throw new ProviderFailure('CONFIG_INVALID');
  const maxTokens = policy.maxObservedPromptTokens;
  const body = embeddingPayload(
    config,
    'query',
    { query: SYNTHETIC_EMBEDDING_CHECK, passages: [] },
    model,
  );
  const payload = {
    ...body,
    provider: {
      only: [policy.route],
      allow_fallbacks: false,
      max_price: { prompt: policy.maxPromptPrice },
    },
  };
  checkedJsonBody(payload);
  return {
    payload,
    decode(reply: unknown): { dimension: number; promptTokens: number } {
      decodeEmbeddingVectors(reply, model, 1, { dimension });
      return {
        dimension,
        promptTokens: observedPromptTokens(reply, maxTokens),
      };
    },
  };
}
