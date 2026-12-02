/** Pure argv construction for the runner's already-admitted local systemd workers. */
export type WorkerLifetime = 'one-shot' | 'extraction-session';

const BASE_PROPERTIES = [
  'MemoryMax=4G',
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
    ...BASE_PROPERTIES.map((property) => '--property=' + property),
    '--property=RuntimeMaxSec=' + runtime,
    ...['HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE', 'HF_DATASETS_OFFLINE'].map(
      (key) => '--setenv=' + key + '=1',
    ),
    '--setenv=OMP_NUM_THREADS=2',
    '--setenv=OMP_THREAD_LIMIT=2',
    '--',
    interpreter,
    '-I',
    '-B',
    entry,
  ];
}
