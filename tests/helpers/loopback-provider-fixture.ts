import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type {
  ProviderConfig,
  ProviderIdentity,
  ProviderLimits,
} from '../../plugin/src/ai/contracts';

export function reply(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

/** All traffic stays on a synthetic, ephemeral local endpoint. The caller
 * supplies the role-specific configuration, not a shared admission grant.
 */
export async function withLoopbackProvider(
  configAt: (port: number) => ProviderConfig,
  run: (cfg: ProviderConfig) => Promise<void>,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<void> {
  const server = createServer(handler);
  await once(server.listen(0, '127.0.0.1'), 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('FIXTURE_ADDRESS');
    await run(configAt(address.port));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

export function loopbackConfig(
  port: number,
  identity: ProviderIdentity,
  limits: ProviderLimits,
): ProviderConfig {
  return {
    state: 'configured',
    transport: 'local',
    origin: 'http://127.0.0.1:' + port,
    identity,
    limits,
  };
}

export function requestArrival() {
  let arrive!: () => void;
  const waiting = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrive, waiting };
}

/** A second request is refused while the first physically occupies the role. */
export async function assertQuotaThenCancel(
  waiting: Promise<void>,
  pending: Promise<unknown>,
  abort: AbortController,
  request: () => Promise<unknown>,
): Promise<void> {
  await waiting;
  await assert.rejects(request(), { message: 'QUOTA_EXCEEDED' });
  abort.abort();
  await assert.rejects(pending, { message: 'CANCELLED' });
}
