import { build } from 'esbuild';
import { workerDefines } from './worker-build.mjs';
import { mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
await mkdir('.test-build', { recursive: true });
const define = await workerDefines();
await build({
  define,
  entryPoints: ['benchmarks/standalone/run.ts'],
  outfile: '.test-build/standalone-benchmark.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
const result = spawnSync(process.execPath, ['.test-build/standalone-benchmark.mjs'], {
  stdio: 'inherit',
  timeout: 60000,
});
process.exitCode = result.status ?? 1;
