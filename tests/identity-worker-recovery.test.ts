import { test, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { SOURCE_FULL_AUDIT_INTERVAL_MS } from '../plugin/src/standalone/shared';
import type { AttachmentPort } from '../plugin/src/standalone/attachment-port';

const interval = SOURCE_FULL_AUDIT_INTERVAL_MS;
const authority = { current: () => true, allows: () => true };

/** Stub only the kernel/launcher boundary, not the bootstrap, protocol, supervisor or port. */
async function workerFixture(t: TestContext) {
  const spawn = cp.spawn;
  const readFile = fs.readFile;
  const config = {
    enabled: true,
    entry: resolve('engine/document_extraction.py'),
    interpreter: await fs.realpath('/usr/bin/true'),
  };
  let attempts = 0;
  let modes: string[] = [];
  const read = mock.method(fs, 'readFile', async (path: string, ...args: unknown[]) => {
    if (path === '/proc/meminfo') return 'MemAvailable: 5242880 kB\n';
    if (path === '/sys/fs/cgroup/cgroup.controllers') return 'memory cpu pids';
    return Reflect.apply(readFile, fs, [path, ...args]);
  });
  const stat = mock.method(fs, 'statfs', async () => ({ bavail: 1024n ** 3n, bsize: 1n }));
  const exec = cp.execFile;
  cp.execFile = Object.assign(
    () => {
      throw Error('unexpected unmocked systemctl');
    },
    {
      [promisify.custom]: async (file: string, args: string[]) => {
        assert.equal(file, '/usr/bin/systemctl');
        assert.equal(args[0], '--user');
        return { stdout: 'LoadState=not-found\nActiveState=inactive\nControlGroup=\n' };
      },
    },
  ) as unknown as typeof cp.execFile;
  const launch = mock.method(cp, 'spawn', (file: string, args: string[]) => {
    assert.equal(file, '/usr/bin/systemd-run');
    assert.ok(args.includes('--property=MemoryMax=2G'));
    const mode = modes[attempts++];
    assert.ok(mode);
    return spawn('python3', [
      '-B',
      '-m',
      'tests.helpers.identity_worker_fixture',
      mode,
      config.entry,
    ]);
  });
  t.after(() => {
    launch.mock.restore();
    cp.execFile = exec;
    stat.mock.restore();
    read.mock.restore();
  });
  // worker-control captures promisified execFile at initialization.
  const { AdvancedIngestRunner } = await import('../plugin/src/advanced/runner');
  const { trustedVaultRoot } = await import('../plugin/src/advanced/source');
  const { createVerifiedAttachmentPort } = await import('../plugin/src/standalone/attachment-port');
  const { RuntimeAdmissionError } = await import('../plugin/src/advanced/runtime-admission');
  return {
    setModes: (...next: string[]) => {
      modes = next;
      attempts = 0;
    },
    attempts: () => attempts,
    isPressure: (e: unknown) => e instanceof RuntimeAdmissionError && e.reason === 'pressure',
    async open(vault: string, now: () => number) {
      const runner = new AdvancedIngestRunner();
      const root = await trustedVaultRoot(vault);
      const port = createVerifiedAttachmentPort(root, 'synthetic', config, runner, now);
      return { runner, port };
    },
  };
}

type WorkerFixture = Awaited<ReturnType<typeof workerFixture>>;

async function recover(f: WorkerFixture, vault: string) {
  f.setModes('memory', 'disk', 'healthy');
  let clock = 0;
  const { port, runner } = await f.open(vault, () => clock);
  const signal = new AbortController().signal;
  const admit = () => port.projectionCompatibility(authority, signal);
  try {
    await assert.rejects(admit(), f.isPressure);
    await assert.rejects(admit());
    assert.equal(f.attempts(), 1);
    clock += interval;
    await assert.rejects(admit(), f.isPressure);
    assert.equal(f.attempts(), 2);
    clock += interval;
    const [compatible] = await Promise.all([admit(), admit()]);
    const { hash } = await import('../plugin/src/standalone/contracts');
    assert.equal(
      compatible({
        sourceId: 'sample.txt',
        sha256: hash('bytes'),
        attachmentIdentity: {
          schema: 'oks-p1-attachment-cache-v1',
          profileId: 'oks-txt-native-v1',
          optionsDigest: hash('oks-p1-native-text-no-ocr-v1'),
          buildId: 'b'.repeat(64),
          runtimeId: 'c'.repeat(64),
        },
      }),
      true,
    );
    assert.equal(f.attempts(), 3);
    assert.equal(runner.busy, false);
    assert.equal(runner.blocked, false);
  } finally {
    await port.close();
  }
}

async function permanent(f: WorkerFixture, vault: string, mode: string) {
  f.setModes(mode, mode, 'healthy');
  let clock = 0;
  const { port, runner } = await f.open(vault, () => clock);
  const signal = new AbortController().signal;
  const admit = () => port.projectionCompatibility(authority, signal);
  const forged = mode === 'forged';
  try {
    await assert.rejects(
      admit(),
      forged ? /ADVANCED_PROTOCOL_INVALID/ : /ADVANCED_RESOURCE_REFUSED/,
    );
    clock += interval;
    await assert.rejects(admit(), forged ? /ATTACHMENT_UNAVAILABLE/ : /ADVANCED_RESOURCE_REFUSED/);
    clock += interval;
    await assert.rejects(admit(), /ATTACHMENT_UNAVAILABLE/);
    clock += interval;
    await assert.rejects(admit(), /ATTACHMENT_UNAVAILABLE/);
    assert.equal(f.attempts(), forged ? 1 : 2);
    assert.equal(runner.busy, false);
    assert.equal(runner.blocked, false);
  } finally {
    await port.close();
  }
}

async function projectionRecovery(f: WorkerFixture, parent: string) {
  const { nativeTextEngine, IDENTITY } = await import('./helpers/segmented-fixture');
  const { hash, StandaloneError } = await import('../plugin/src/standalone/contracts');
  const { search } = await import('./helpers/standalone-fixture');
  const seed = await nativeTextEngine(parent, ['stabletoken'], async () => {}, true, {
    ...IDENTITY,
    optionsDigest: hash('oks-p1-native-text-no-ocr-v1'),
    buildId: 'b'.repeat(64),
    runtimeId: 'c'.repeat(64),
  });
  seed.paths.push('b.txt');
  await fs.writeFile(join(seed.vault, 'b.txt'), 'obsoletetoken');
  await seed.engine.start();
  await seed.engine.whenIdle();
  await seed.engine.close();
  f.setModes('memory', 'memory', 'healthy');
  let now = Date.now();
  let heavy = false;
  const calls: string[] = [];
  const { port } = await f.open(seed.vault, () => now);
  const engine = await seed.open(
    {
      projectionCompatibility: port.projectionCompatibility,
      close: port.close,
      // Preserve the existing synthetic extraction/verification fixture. Only the
      // real compatibility admission is under test here, not the format parser.
      parse: async (...args: Parameters<AttachmentPort['parse']>) => {
        await port.projectionCompatibility(args[2], args[3]);
        calls.push(args[0]);
        if (!heavy) throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
        return seed.defaultPort.parse(...args);
      },
    },
    seed.reader,
    () => now,
  );
  const audit = async () => {
    now += interval + 1;
    await engine.search(search('markdowntoken'));
    await engine.whenIdle();
  };
  const hits = async (term: string) =>
    (await engine.search(search(term))).hits.map((h) => h.sourceId);
  try {
    await fs.writeFile(join(seed.vault, 'b.txt'), 'updatedtoken');
    seed.paths.push('new.txt');
    await fs.writeFile(join(seed.vault, 'new.txt'), 'freshtoken');
    await fs.writeFile(join(seed.vault, 'card.md'), 'markdowntoken');
    await engine.start();
    await engine.whenIdle();
    assert.equal(f.attempts(), 1);
    assert.deepEqual(await hits('markdowntoken'), ['card.md']);
    assert.deepEqual(await hits('stabletoken'), []);
    await audit();
    assert.equal(f.attempts(), 2);
    assert.deepEqual(await hits('stabletoken'), []);
    assert.deepEqual(await hits('obsoletetoken'), []);
    await audit();
    assert.equal(f.attempts(), 3);
    assert.equal(engine.status().attachmentCoverage?.txt.ok, 1);
    assert.equal(engine.status().attachmentCoverage?.txt.unavailable, 2);
    assert.deepEqual(await hits('stabletoken'), ['a.txt']);
    assert.deepEqual(await hits('obsoletetoken'), []);
    assert.deepEqual(await hits('freshtoken'), []);
    assert.deepEqual(await hits('markdowntoken'), ['card.md']);
    assert.equal(calls.includes('a.txt'), false);
    heavy = true;
    calls.length = 0;
    await audit();
    assert.equal(engine.status().attachmentCoverage?.txt.ok, 3);
    assert.deepEqual(calls.sort(), ['b.txt', 'new.txt']);
    assert.deepEqual(await hits('updatedtoken'), ['b.txt']);
    assert.deepEqual(await hits('freshtoken'), ['new.txt']);
  } finally {
    await engine.close();
    seed.abort.abort();
  }
}

test('actual identity worker outcomes through supervisor and attachment admission', async (t) => {
  const f = await workerFixture(t);
  const vault = await fs.mkdtemp(join(tmpdir(), 'oks-identity-worker-'));
  t.after(() => fs.rm(vault, { recursive: true, force: true }));
  await t.test('repeated pressure recovers without recreating the port', () => recover(f, vault));
  for (const mode of [
    'controls',
    'wrong-cap',
    'offline',
    'tamper',
    'malformed',
    'unknown',
    'forged',
  ]) {
    await t.test('bounded fail-closed refusal: ' + mode, () => permanent(f, vault, mode));
  }
  await t.test('persisted projection recovery, stale suppression and heavy deferral', async () => {
    const { fixture } = await import('./helpers/segmented-fixture');
    await fixture((parent) => projectionRecovery(f, parent));
  });
});
