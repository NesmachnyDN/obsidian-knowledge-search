/** Existing host resource envelope; distinguish pressure from a rejected configuration. */
import { readFile, statfs } from 'node:fs/promises';
import { IngestError } from './protocol';

export type AdmissionProfile = 'heavy' | 'identity-only';
const FREE_RESERVE = (5 * 1024 ** 3) / 2;
const FREE_DISK = 1024 ** 3;

export class RuntimeAdmissionError extends IngestError {
  constructor(readonly reason: 'pressure' | 'configuration') {
    super('ADVANCED_RESOURCE_REFUSED');
  }
}
export async function checkHostResources(profile: AdmissionProfile = 'heavy'): Promise<void> {
  const memory = (profile === 'identity-only' ? 2 : 4) * 1024 ** 3;
  if (process.platform !== 'linux') throw new RuntimeAdmissionError('configuration');
  const controllers = (await readFile('/sys/fs/cgroup/cgroup.controllers', 'utf8')).split(/\s+/);
  if (!['memory', 'cpu', 'pids'].every((x) => controllers.includes(x)))
    throw new RuntimeAdmissionError('configuration');
  const mem = (await readFile('/proc/meminfo', 'utf8')).match(/^MemAvailable:\s*(\d+)\s*kB/m);
  if (!mem) throw new RuntimeAdmissionError('configuration');
  if (Number(mem[1]) * 1024 < memory + FREE_RESERVE) throw new RuntimeAdmissionError('pressure');
  const root = await statfs('/tmp', { bigint: true });
  if (root.bavail * root.bsize < BigInt(FREE_DISK)) throw new RuntimeAdmissionError('pressure');
}

/** A generic worker refusal does not establish a transient host-pressure cause. */
export function retryableRuntimeRefusal(
  error: unknown,
  ambiguousRetryUsed: boolean,
): 'pressure' | 'unknown' | null {
  if (error instanceof RuntimeAdmissionError)
    return error.reason === 'pressure' ? 'pressure' : null;
  return error instanceof IngestError &&
    error.code === 'ADVANCED_RESOURCE_REFUSED' &&
    !ambiguousRetryUsed
    ? 'unknown'
    : null;
}
