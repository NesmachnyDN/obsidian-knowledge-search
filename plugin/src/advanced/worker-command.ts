/** Pure argv construction for the runner's already-admitted local systemd workers. */
import { createHash } from 'node:crypto';
import { IngestError } from './protocol';

export type WorkerLifetime = 'one-shot' | 'extraction-session' | 'identity-only';
declare const __OKS_IDENTITY_BOOTSTRAP__: string;
declare const __OKS_IDENTITY_BOOTSTRAP_SHA256__: string;

function identityArguments(entry: string): string[] {
  const source = __OKS_IDENTITY_BOOTSTRAP__;
  if (createHash('sha256').update(source).digest('hex') !== __OKS_IDENTITY_BOOTSTRAP_SHA256__)
    throw new IngestError('ADVANCED_UNAVAILABLE');
  return ['-I', '-B', '-S', '-c', source, entry];
}

const BASE_PROPERTIES = [
  'MemorySwapMax=0',
  'CPUQuota=200%',
  'TasksMax=64',
  'KillMode=control-group',
  'TimeoutStopSec=1s',
  'RestrictAddressFamilies=AF_UNIX',
  'NoNewPrivileges=yes',
];

export function workerArguments(
  unit: string,
  interpreter: string,
  entry: string,
  lifetime: WorkerLifetime,
): string[] {
  const runtime = lifetime === 'extraction-session' ? '300s' : '120s';
  return [
    '--user',
    '--quiet',
    '--collect',
    '--wait',
    '--pipe',
    '--service-type=exec',
    '--unit=' + unit,
    '--property=MemoryMax=' + (lifetime === 'identity-only' ? '2G' : '4G'),
    ...BASE_PROPERTIES.map((property) => '--property=' + property),
    '--property=RuntimeMaxSec=' + runtime,
    ...['HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE', 'HF_DATASETS_OFFLINE'].map(
      (key) => '--setenv=' + key + '=1',
    ),
    '--setenv=OMP_NUM_THREADS=2',
    '--setenv=OMP_THREAD_LIMIT=2',
    '--',
    interpreter,
    ...(lifetime === 'identity-only' ? identityArguments(entry) : ['-I', '-B', entry]),
  ];
}
