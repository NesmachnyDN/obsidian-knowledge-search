import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareCloudEmbeddingProbe } from '../plugin/src/ai/embedding-wire';
import { pilotConfig } from '../plugin/src/ai/loopback-json';
import type { ProviderConfig } from '../plugin/src/ai/contracts';

const config: ProviderConfig = {
  state: 'configured',
  transport: 'cloud',
  origin: 'https://embedding.example.com',
  identity: { model: 'synthetic/embedding', revision: 'fixture-v1' },
  limits: {
    timeoutMs: 1500,
    maxInputBytes: 4096,
    maxCandidates: 20,
    maxOutputTokens: 32,
    maxConcurrent: 1,
  },
};
const policy = {
  allowedOrigin: config.origin,
  route: 'synthetic-route',
  maxObservedPromptTokens: 32,
  maxPromptPrice: 0.6,
};
const reply = {
  object: 'list',
  model: config.identity.model,
  data: [{ object: 'embedding', index: 0, embedding: [1, 0, 0] }],
  usage: { prompt_tokens: 4, total_tokens: 4 },
};

test('cloud probe only prepares synthetic input and explicit route; no space admission', () => {
  const probe = prepareCloudEmbeddingProbe(config, 3, policy);
  assert.deepEqual(probe.payload, {
    model: config.identity.model,
    input: ['OKS connection check'],
    encoding_format: 'float',
    provider: {
      only: [policy.route],
      allow_fallbacks: false,
      max_price: { prompt: policy.maxPromptPrice },
    },
  });
  assert.deepEqual(probe.decode(reply), { dimension: 3, promptTokens: 4 });
  const alternate = { ...config, identity: { ...config.identity, model: 'other/model' } };
  assert.equal(prepareCloudEmbeddingProbe(alternate, 3, policy).payload.model, 'other/model');
  assert.equal(config.identity.revision, 'fixture-v1');
  assert.throws(() => pilotConfig(config), { message: 'ENDPOINT_DENIED' });
});

test('cloud probe rejects invalid routes, origin, model and ceilings', () => {
  for (const origin of ['https://other.example.com', 'https://embedding.example.com.evil.com']) {
    assert.throws(() => prepareCloudEmbeddingProbe({ ...config, origin }, 3, policy), {
      message: 'ENDPOINT_DENIED',
    });
  }
  for (const invalid of [
    { ...policy, allowedOrigin: 'http://embedding.example.com' },
    { ...policy, allowedOrigin: 'https://embedding.example.com/path' },
    { ...policy, route: '' },
    { ...policy, route: 'route\n' },
    { ...policy, route: ['route'] },
    { ...policy, maxObservedPromptTokens: 0 },
    { ...policy, maxObservedPromptTokens: 1.5 },
    { ...policy, maxObservedPromptTokens: 8193 },
    { ...policy, maxPromptPrice: -1 },
    { ...policy, maxPromptPrice: Infinity },
    { ...policy, extra: true },
    null,
  ]) {
    assert.throws(() => prepareCloudEmbeddingProbe(config, 3, invalid as typeof policy), {
      message: 'CONFIG_INVALID',
    });
  }
  for (const dimension of [0, 4097, 1.5, NaN]) {
    assert.throws(() => prepareCloudEmbeddingProbe(config, dimension, policy), {
      message: 'CONFIG_INVALID',
    });
  }
  const invalidModel = { ...config, identity: { ...config.identity, model: 'model\n' } };
  assert.throws(() => prepareCloudEmbeddingProbe(invalidModel, 3, policy), {
    message: 'CONFIG_INVALID',
  });
});

test('cloud probe requires exact returned model and bounded valid vector and usage', () => {
  const { decode } = prepareCloudEmbeddingProbe(config, 3, policy);
  assert.throws(() => decode({ ...reply, model: 'synthetic/embedding@fixture-v1' }), {
    message: 'MODEL_MISMATCH',
  });
  for (const invalid of [
    { ...reply, object: 'other' },
    { ...reply, data: [] },
    { ...reply, data: [reply.data[0], reply.data[0]] },
    { ...reply, data: [{ ...reply.data[0], index: 1 }] },
    { ...reply, data: [{ ...reply.data[0], embedding: [1, 0] }] },
    { ...reply, data: [{ ...reply.data[0], embedding: [0, 0, 0] }] },
    { ...reply, data: [{ ...reply.data[0], embedding: [Infinity, 0, 0] }] },
    { ...reply, usage: undefined },
    { ...reply, usage: { prompt_tokens: 33, total_tokens: 33 } },
    { ...reply, usage: { prompt_tokens: -1, total_tokens: -1 } },
    { ...reply, usage: { prompt_tokens: 1.5, total_tokens: 1.5 } },
    { ...reply, usage: { prompt_tokens: 4, total_tokens: 5 } },
    { ...reply, usage: { ...reply.usage, completion_tokens: 1 } },
  ]) {
    assert.throws(() => decode(invalid), { message: 'INVALID_RESPONSE' });
  }
});
