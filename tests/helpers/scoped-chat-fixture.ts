import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type ProviderConfig } from '../../plugin/src/ai/contracts';

const reply = (res: ServerResponse, value: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
async function generationFixture(
  run: (config: ProviderConfig) => Promise<void>,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('FIXTURE_ADDRESS');
    await run({
      state: 'configured',
      transport: 'local',
      origin: `http://127.0.0.1:${address.port}`,
      identity: { model: 'synthetic-generator', revision: 'fixture-v1' },
      limits: {
        timeoutMs: 1000,
        maxInputBytes: 4096,
        maxCandidates: 3,
        maxOutputTokens: 32,
        maxConcurrent: 1,
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
const generated = (claims: unknown) => ({
  model: 'synthetic-generator@fixture-v1',
  usage: { completion_tokens: 4 },
  choices: [
    {
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: JSON.stringify({ claims }) },
    },
  ],
});

export { reply, generationFixture, generated };
