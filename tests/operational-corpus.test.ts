import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('P1.5 operational inventory emits aggregate metrics without paths, filenames or content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oks-operational-inventory-'));
  try {
    await mkdir(join(root, 'public'), { recursive: true });
    await mkdir(join(root, 'excluded'), { recursive: true });
    await mkdir(join(root, '.hidden'), { recursive: true });
    await writeFile(join(root, 'public', 'SECRET-NAME.md'), 'SECRET-CONTENT');
    await writeFile(join(root, 'public', 'sheet.xlsx'), Buffer.alloc(17));
    await writeFile(join(root, 'public', 'ignored.bin'), Buffer.alloc(3));
    await writeFile(join(root, 'excluded', 'private.pdf'), Buffer.alloc(19));
    await writeFile(join(root, '.hidden', 'hidden.txt'), 'HIDDEN');
    const run = spawnSync(
      process.execPath,
      [
        'scripts/operational-corpus.mjs',
        'inventory',
        '--vault-path',
        root,
        '--exclude',
        'excluded',
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);
    const output = run.stdout.trim();
    const value = JSON.parse(output);
    assert.equal(value.ok, true);
    assert.equal(value.supportedSources, 2);
    assert.equal(value.formats.markdown.files, 1);
    assert.equal(value.formats.xlsx.files, 1);
    assert.equal(value.formats.pdf.files, 0);
    assert.equal(value.formats.txt.files, 0);
    assert.equal(value.unsupportedFiles, 1);
    for (const secret of [root, 'SECRET-NAME', 'SECRET-CONTENT', 'private.pdf', 'hidden.txt'])
      assert.equal(output.includes(secret), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P1.5 operational inventory rejects unsafe exclusions without echoing them', () => {
  const unsafe = '/DO-NOT-ECHO';
  const run = spawnSync(
    process.execPath,
    ['scripts/operational-corpus.mjs', 'inventory', '--vault-path', '/tmp', '--exclude', unsafe],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  assert.notEqual(run.status, 0);
  assert.equal(run.stdout.includes(unsafe), false);
  assert.equal(JSON.parse(run.stdout).error, 'INVALID_REQUEST');
});

async function runReadiness(value: object, delay: number, poll: number, error?: string) {
  const root = await mkdtemp(join(tmpdir(), 'oks-readiness-'));
  try {
    const executable = join(root, 'fixture-cli');
    const frame = JSON.stringify(
      error ? { apiVersion: 1, ok: false, error } : { apiVersion: 1, ok: true, value },
    );
    await writeFile(
      executable,
      '#!/usr/bin/env node\nsetTimeout(() => console.log(' +
        JSON.stringify(frame) +
        '), ' +
        delay +
        ');\n',
      { mode: 0o700 },
    );
    const run = spawnSync(
      process.execPath,
      [
        'scripts/operational-corpus.mjs',
        'wait-ready',
        '--vault',
        'synthetic',
        '--timeout-ms',
        '1000',
        '--poll-ms',
        String(poll),
      ],
      { encoding: 'utf8', env: { ...process.env, OBSIDIAN_CLI: executable }, timeout: 5000 },
    );
    assert.ifError(run.error);
    return { exit: run.status, value: JSON.parse(run.stdout) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('readiness rejects a ready response arriving after the overall deadline', async () => {
  const result = await runReadiness({ status: 'ready', busy: false }, 1600, 100);
  assert.equal(result.exit, 4);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.error, 'READINESS_TIMEOUT');
  assert(result.value.elapsedMs < 2500);
});

test('busy degraded status cannot mask readiness expiry or extend the poll deadline', async () => {
  const result = await runReadiness(
    { status: 'degraded', busy: true, error: 'EVIDENCE_INCOMPLETE' },
    0,
    10000,
  );
  assert.equal(result.exit, 4);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.status, 'degraded');
  assert.equal(result.value.error, 'READINESS_TIMEOUT');
  assert(result.value.elapsedMs < 2500);
});

test('settled ready and degraded statuses retain their existing exit semantics', async () => {
  for (const [status, exit] of [
    ['ready', 0],
    ['degraded', 6],
  ] as const) {
    const result = await runReadiness({ status, busy: false }, 0, 100);
    assert.equal(result.exit, exit);
    assert.equal(result.value.ok, true);
    assert.equal(result.value.status, status);
  }
});

test('readiness preserves an early typed native failure', async () => {
  const result = await runReadiness({}, 0, 100, 'DISABLED');
  assert.equal(result.exit, 4);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.error, 'DISABLED');
});
