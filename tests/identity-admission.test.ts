import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import {
  checkHostResources,
  RuntimeAdmissionError,
} from '../plugin/src/advanced/runtime-admission';

test('host admission uses independent exact budgets and preserves reserve', async () => {
  let available = 0;
  const gib = 1024 ** 3;
  const reads = mock.method(fs, 'readFile', async (path: string) =>
    path.endsWith('cgroup.controllers')
      ? 'memory cpu pids'
      : `MemAvailable: ${available / 1024} kB\n`,
  );
  const disk = mock.method(fs, 'statfs', async () => ({ bavail: 1024n ** 3n, bsize: 1n }));
  try {
    for (const [profile, threshold] of [
      ['identity-only', 4.5],
      ['heavy', 6.5],
    ] as const) {
      available = threshold * gib - 1024;
      await assert.rejects(
        checkHostResources(profile),
        (error) => error instanceof RuntimeAdmissionError && error.reason === 'pressure',
      );
      available += 1024;
      await checkHostResources(profile);
    }
    available = 5 * gib;
    await checkHostResources('identity-only');
    await assert.rejects(checkHostResources(), RuntimeAdmissionError);
    const runner = new AdvancedIngestRunner();
    try {
      await assert.rejects(
        runner.extract(
          { enabled: true, interpreter: '/synthetic/python', entry: '/synthetic/worker.py' },
          { path: '/synthetic', id: 'a'.repeat(64), dev: 1, ino: 1 },
          'a.txt',
          'b'.repeat(64),
          'oks-txt-native-v1',
        ),
        (error) => error instanceof RuntimeAdmissionError && error.reason === 'pressure',
      );
    } finally {
      await runner.stop();
    }
  } finally {
    reads.mock.restore();
    disk.mock.restore();
  }
});
