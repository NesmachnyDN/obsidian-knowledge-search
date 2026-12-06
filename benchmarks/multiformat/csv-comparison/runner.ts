/** Synthetic-only transport adapter to the existing attachment/cache owner. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { AdvancedIngestRunner } from '../../../plugin/src/advanced/runner';
import { readAttachmentSource, type TrustedVaultRoot } from '../../../plugin/src/advanced/source';
import type {
  ExtractionConfig,
  ExtractionProfile,
  ExtractionReply,
} from '../../../plugin/src/advanced/extraction-protocol';
import { PROFILE, type ProbeInput } from './project';

export type Mode = 'python' | 'js';
export type ProbeRuntime = {
  python: string;
  reference: string;
  worker: string;
  buildIds: Record<Mode, string>;
  runtimeIds: Record<Mode, string>;
};
const LIMIT = 8 * 1024 * 1024;

function reference(
  runtime: ProbeRuntime,
  input: ProbeInput,
  signal: AbortSignal,
  started: () => void,
): Promise<ExtractionReply> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      runtime.python,
      [
        '-I',
        '-S',
        '-B',
        runtime.reference,
        input.sourceId,
        input.scopeId,
        input.requestId,
        input.digest,
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let error: Error | undefined;
    let size = 0;
    const chunks: Buffer[] = [];
    const stop = (reason: Error) => {
      error ??= reason;
      child.kill('SIGKILL');
    };
    const cancel = () => stop(new Error('probe reference cancelled'));
    const deadline = setTimeout(() => stop(new Error('probe reference timeout')), 5000);
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', (failure) => {
      error ??= failure;
    });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > LIMIT) stop(new Error('probe reference response bound'));
      else if (!error) chunks.push(chunk);
    });
    child.once('close', (code) => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', cancel);
      if (error || code !== 0) reject(error ?? new Error('probe reference failed'));
      else {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as ExtractionReply);
        } catch (parseError) {
          reject(parseError);
        }
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input.raw);
    started();
    if (signal.aborted) cancel();
  });
}

async function nativeWorker(
  runtime: ProbeRuntime,
  input: ProbeInput,
  signal: AbortSignal,
  started: () => void,
): Promise<ExtractionReply> {
  const thread = new Worker(runtime.worker, {
    workerData: input,
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
  });
  let cancel: () => void = () => {};
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(new Error('probe worker cancelled'));
      signal.addEventListener('abort', cancel, { once: true });
      deadline = setTimeout(() => reject(new Error('probe worker timeout')), 5000);
      thread.once('message', (reply) => resolve(reply as ExtractionReply));
      thread.once('error', reject);
      thread.once('exit', () => reject(new Error('probe worker exited without reply')));
      started();
      if (signal.aborted) cancel();
    });
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', cancel);
    await thread.terminate();
  }
}

export class ComparisonRunner extends AdvancedIngestRunner {
  calls = 0;
  replies: ExtractionReply[] = [];
  onStarted: () => void = () => {};
  private active?: { controller: AbortController; settled: Promise<ExtractionReply> };
  constructor(
    private readonly mode: Mode,
    private readonly runtime: ProbeRuntime,
  ) {
    super();
  }

  override async extract(
    config: ExtractionConfig,
    root: TrustedVaultRoot,
    sourcePath: string,
    digest: string,
    profileId: ExtractionProfile,
  ): Promise<ExtractionReply> {
    if (!config.enabled || this.active || profileId !== PROFILE || !sourcePath.endsWith('.csv'))
      throw new Error('comparison extractor unavailable');
    const controller = new AbortController();
    const settled = this.execute(root, sourcePath, digest, controller.signal);
    this.active = { controller, settled };
    try {
      const reply = await settled;
      this.replies.push(reply);
      return reply;
    } finally {
      this.active = undefined;
    }
  }

  private async execute(
    root: TrustedVaultRoot,
    sourceId: string,
    digest: string,
    signal: AbortSignal,
  ): Promise<ExtractionReply> {
    const original = await readAttachmentSource(root, sourceId);
    if (original.sha256 !== digest || original.bytes.byteLength > 65536)
      throw new Error('comparison source changed or over bound');
    signal.throwIfAborted();
    this.calls++;
    const input = {
      sourceId,
      scopeId: root.id,
      requestId: randomBytes(24).toString('hex'),
      raw: original.bytes,
      digest,
    };
    const invoke = this.mode === 'python' ? reference : nativeWorker;
    const reply = await invoke(this.runtime, input, signal, this.onStarted);
    signal.throwIfAborted();
    if (Buffer.byteLength(JSON.stringify(reply)) > LIMIT) throw new Error('comparison reply bound');
    return reply;
  }

  override async stop(): Promise<void> {
    const active = this.active;
    if (!active) return;
    active.controller.abort();
    await active.settled.catch(() => {});
  }
}
