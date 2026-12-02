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
