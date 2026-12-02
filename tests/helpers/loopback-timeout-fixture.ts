import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import type { ProviderConfig } from '../../plugin/src/ai/contracts';

type Fixture = (
  run: (cfg: ProviderConfig) => Promise<void>,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) => Promise<void>;

/** Assert the common terminal-reason contract using the actual role transport. */
export async function assertLateSocketTimeout(
  t: TestContext,
  fixture: Fixture,
  advanceMs: number,
  dispatch: (cfg: ProviderConfig, wall: number) => Promise<unknown>,
): Promise<void> {
  let wall = Date.now(),
    mono = performance.now(),
    boot = os.uptime(),
    calls = 0;
  await fixture(
    async (cfg) => {
      t.mock.method(Date, 'now', () => wall);
      t.mock.method(performance, 'now', () => mono);
      t.mock.method(os, 'uptime', () => boot);
      try {
        await assert.rejects(dispatch(cfg, wall), { message: 'TIMEOUT' });
        assert.equal(calls, 1);
      } finally {
        t.mock.restoreAll();
      }
    },
    (req) => {
      calls++;
      req.resume();
      req.on('end', () => {
        mono += advanceMs;
        wall += advanceMs;
        req.socket.destroy();
      });
    },
  );
}
