import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workerArguments } from '../plugin/src/advanced/worker-command';

const unit = 'oks-ingest-synthetic.service';
const interpreter = '/synthetic/python with spaces';
const entry = '/synthetic/worker;$(not-a-command).py';

// Freeze the prior launch contract independently of the implementation constants.
const prefix = `--user
--quiet
--collect
--wait
--pipe
--service-type=exec
--unit=${unit}
--property=MemoryMax=4G
--property=MemorySwapMax=0
--property=CPUQuota=200%
--property=TasksMax=64
--property=KillMode=control-group
--property=TimeoutStopSec=1s
--property=RestrictAddressFamilies=AF_UNIX
--property=NoNewPrivileges=yes`;
const suffix = `--setenv=HF_HUB_OFFLINE=1
--setenv=TRANSFORMERS_OFFLINE=1
--setenv=HF_DATASETS_OFFLINE=1
--setenv=OMP_NUM_THREADS=2
--setenv=OMP_THREAD_LIMIT=2
--`;

test('worker launch preserves all limits, offline flags, argument order and lifetime-specific deadline', () => {
  const cases = [
    ['one-shot', '120s'],
    ['extraction-session', '300s'],
  ] as const;
  for (const [lifetime, seconds] of cases) {
    const expected = `${prefix}\n--property=RuntimeMaxSec=${seconds}\n${suffix}`.split('\n');
    expected.push(interpreter, '-I', '-B', entry);
    assert.deepEqual(workerArguments(unit, interpreter, entry, lifetime), expected);
  }
});

test('worker argv mutation cannot change a subsequent launch policy', () => {
  const first = workerArguments(unit, interpreter, entry, 'one-shot');
  const original = first.slice();
  first.splice(0, first.length, '--property=MemoryMax=infinity');
  assert.deepEqual(workerArguments(unit, interpreter, entry, 'one-shot'), original);
});

test('identity-only selects fixed packaged entry and never launches extraction entry', async () => {
  const { readFile } = await import('node:fs/promises');
  const expected =
    `${prefix.replace('MemoryMax=4G', 'MemoryMax=2G')}\n--property=RuntimeMaxSec=120s\n${suffix}`.split(
      '\n',
    );
  expected.push(
    interpreter,
    '-I',
    '-B',
    '-S',
    '-c',
    await readFile('engine/control/identity_bootstrap.py', 'utf8'),
    entry,
  );
  assert.deepEqual(workerArguments(unit, interpreter, entry, 'identity-only'), expected);
});
