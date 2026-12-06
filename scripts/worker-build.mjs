import { build } from 'esbuild';
import { createHash } from 'node:crypto';

// Build once per invocation; the same reviewed browser source feeds production,
// test adapters and benchmarks. No runtime path or dynamic dependency.
export async function workerDefines() {
  const worker = await build({
    entryPoints: ['plugin/src/standalone/worker-entry.ts'],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    write: false,
    metafile: true,
    banner: { js: '/* OKS_EMBEDDED_WORKER_V1 */' },
  });
  if (Object.keys(worker.metafile.inputs).some((path) => path.includes('node_modules')))
    throw new Error('Unexpected bundled worker dependency');
  const source = worker.outputFiles[0]?.text;
  if (worker.outputFiles.length !== 1 || !source || Buffer.byteLength(source) > 128 * 1024)
    throw new Error('Invalid bundled worker size or output');
  return {
    __OKS_MARKDOWN_WORKER__: JSON.stringify(source),
    __OKS_MARKDOWN_WORKER_SHA256__: JSON.stringify(
      createHash('sha256').update(source).digest('hex'),
    ),
  };
}
