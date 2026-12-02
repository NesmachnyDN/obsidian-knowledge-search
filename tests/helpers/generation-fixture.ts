import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProviderConfig } from '../../plugin/src/ai/contracts';
import { loopbackConfig, withLoopbackProvider } from './loopback-provider-fixture';
export { reply } from './loopback-provider-fixture';
export const token = 'synthetic-token';
export const input = {
  query: 'REQ-42',
  passages: [
    { id: 0, text: 'REQ-42: original evidence' },
    { id: 1, text: 'REQ-42: second evidence' },
  ],
};
export const model = 'synthetic-generator@fixture-v1';
export const context = (signal = new AbortController().signal) => ({
  signal,
  deadlineUnixMs: Date.now() + 3000,
});
export const good = (
  claims: unknown = [
    { kind: 'quotation', text: 'original evidence', citationIds: [0] },
    { kind: 'inference', text: 'The requirements may be related.', citationIds: [0, 1] },
  ],
) => ({
  model,
  usage: { completion_tokens: 25 },
  choices: [
    {
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: JSON.stringify({ claims }) },
    },
  ],
});

const configAt = (port: number): ProviderConfig =>
  loopbackConfig(
    port,
    { model: 'synthetic-generator', revision: 'fixture-v1' },
    {
      timeoutMs: 1500,
      maxInputBytes: 4096,
      maxCandidates: 3,
      maxOutputTokens: 32,
      maxConcurrent: 1,
    },
  );
export function fixture(
  run: (cfg: ProviderConfig) => Promise<void>,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<void> {
  return withLoopbackProvider(configAt, run, handler);
}
