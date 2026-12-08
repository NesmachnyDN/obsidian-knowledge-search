import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { IngestError } from './protocol';

const exec = promisify(execFile);
const WHITELIST_ENV = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
export const localEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
  };
  for (const key of WHITELIST_ENV) if (process.env[key]) env[key] = process.env[key]!;
  return env;
};
export async function runSystemctl(args: string[]): Promise<string> {
  const result = await exec('/usr/bin/systemctl', ['--user', ...args], {
    shell: false,
    timeout: 3500,
    maxBuffer: 8192,
    env: localEnv(),
  });
  return result.stdout;
}
export async function unitState(
  unit: string,
): Promise<{ load: string; active: string; group: string }> {
  const raw = await runSystemctl(['show', unit, '--property=LoadState,ActiveState,ControlGroup']);
  const pairs = new Map(
    raw
      .trim()
      .split('\n')
      .map((x) => [x.split('=')[0], x.slice(x.indexOf('=') + 1)]),
  );
  return {
    load: pairs.get('LoadState') ?? '',
    active: pairs.get('ActiveState') ?? '',
    group: pairs.get('ControlGroup') ?? '',
  };
}
export async function stopped(unit: string): Promise<boolean> {
  const state = await unitState(unit);
  return (
    (state.load === 'not-found' || state.active === 'inactive' || state.active === 'failed') &&
    (state.group === '' || state.group === '/')
  );
}
export async function stopUnit(unit: string): Promise<void> {
  if (await stopped(unit)) return;
  try {
    await runSystemctl(['stop', unit]);
  } catch {}
  if (!(await stopped(unit))) {
    // A failed stop is not proof of no running descendants: new admission is blocked.
    throw new IngestError('ADVANCED_UNAVAILABLE');
  }
}

/** Non-identity operations retain the historical successful-exit requirement. */
export function successfulWorkerOutput(output: Buffer, code: number | null): Buffer {
  if (code !== 0) throw new IngestError('ADVANCED_EXIT');
  return output;
}
