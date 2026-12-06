import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';
import test from 'node:test';

const helper = resolve('scripts/obsidian-host-phase.sh');
async function withFakeCli(action: (cli: string, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'oks-phase-'));
  try {
    await mkdir(join(root, 'scripts'));
    const cli = join(root, 'fake-cli');
    await writeFile(
      cli,
      '#!/bin/sh\n[ "$#" = 2 ] || exit 3\n[ "$1" = eval ] || exit 4\nprintf "%s" "$2"\n',
      { mode: 0o700 },
    );
    await action(cli, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
function invocation(cli: string, repo: string, script: string, phase: string) {
  return spawnSync(
    'bash',
    [
      '-c',
      'set -euo pipefail; source "$1"; cli="$2"; repo="$3"; run_host_phase 5s "$4" "$5"',
      'phase-test',
      helper,
      cli,
      repo,
      script,
      phase,
    ],
    { encoding: 'utf8', timeout: 8000 },
  );
}

test('phase helper invokes formatted and legacy arrow expressions, not the argument alone', async () => {
  await withFakeCli(async (cli, root) => {
    for (const body of [
      'async (phase) => { return "PASS:" + phase; };\n',
      '(async phase => "PASS:" + phase)\n',
    ]) {
      await writeFile(join(root, 'scripts', 'fixture.js'), body);
      const result = invocation(cli, root, 'fixture.js', 'initial');
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.startsWith('code='));
      assert.equal(await new Script(result.stdout.slice(5)).runInNewContext(), 'PASS:initial');
    }
  });
});

test('all four actual phase functions compile as explicit invocations without executing host code', async () => {
  await withFakeCli(async (cli) => {
    for (const name of [
      'p1-native',
      'native-scope',
      'policy-2e3d3b-host',
      'lifecycle-production',
    ]) {
      const result = invocation(
        cli,
        process.cwd(),
        `obsidian-${name}-smoke.js`,
        'reopen-and-invalidate',
      );
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.startsWith('code=('));
      assert.ok(result.stdout.endsWith(')("reopen-and-invalidate")'));
      assert.doesNotThrow(() => new Script(result.stdout.slice(5)));
    }
  });
});

test('phase helper rejects malformed phases and missing sources before invoking the CLI', async () => {
  await withFakeCli(async (cli, root) => {
    await writeFile(join(root, 'scripts', 'fixture.js'), 'async phase => phase;');
    const invalid = invocation(cli, root, 'fixture.js', 'initial"');
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, '');
    const missing = invocation(cli, root, 'missing.js', 'initial');
    assert.notEqual(missing.status, 0);
    assert.equal(missing.stdout, '');
  });
});
