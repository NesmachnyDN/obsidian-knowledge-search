import { build } from 'esbuild';
import { workerDefines } from './worker-build.mjs';
import { mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args.length !== 1 || !['--capture', '--fixture'].includes(args[0])) throw Error('MODE_INVALID');
await mkdir('.test-build', { recursive: true });
const define = await workerDefines();
await build({
  define,
  entryPoints: ['benchmarks/rerank/run.ts'],
  outfile: '.test-build/rerank-benchmark.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
const result = spawnSync(process.execPath, ['.test-build/rerank-benchmark.mjs', ...args], {
  stdio: 'inherit',
  timeout: 60000,
});
process.exitCode = result.status ?? 1;
