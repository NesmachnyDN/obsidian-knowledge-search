import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { IngestError } from './protocol';

export const EXTRACTION_SESSION_RUNTIME_MS = 300_000;
export const EXTRACTION_SESSION_REQUEST_LIMIT = 256;
const MAX_STDERR = 16_384;
const REQUEST_STOP_HEADROOM_MS = 5_000;

type Active<R = unknown> = {
  parse(value: Buffer): R;
  resolve(value: R): void;
  reject(error: IngestError): void;
  timer: NodeJS.Timeout;
  abort(): void;
  signal: AbortSignal;
  maxResponse: number;
};

/** One outstanding newline-delimited v5 exchange over an owned worker pipe.
 * Cgroup admission and retirement remain the runner's responsibility. */
export class ExtractionSession {
  private output = Buffer.alloc(0);
  private stderrBytes = 0;
  private active?: Active;
  private terminal?: IngestError;
  private retiring = false;
  private count = 0;

  constructor(
    readonly child: ChildProcessWithoutNullStreams,
    readonly startedUnixMs = Date.now(),
  ) {
    child.stdout.on('data', (value: Buffer) => this.stdout(value));
    child.stderr.on('data', (value: Buffer) => this.stderr(value));
    child.on('error', () => this.fail(new IngestError('ADVANCED_UNAVAILABLE')));
    child.once('close', () => {
      if (!this.retiring) this.fail(new IngestError('ADVANCED_EXIT'));
    });
  }

  get requests(): number {
    return this.count;
  }
  get failure(): IngestError | undefined {
    return this.terminal;
  }

  canStart(deadlineMs: number, now = Date.now()): boolean {
    return (
      !this.retiring &&
      !this.terminal &&
      this.count < EXTRACTION_SESSION_REQUEST_LIMIT &&
      now - this.startedUnixMs + deadlineMs + REQUEST_STOP_HEADROOM_MS <
        EXTRACTION_SESSION_RUNTIME_MS
    );
  }

  retire(): void {
    this.retiring = true;
  }

  exchange<R>(
    payload: Buffer,
    parse: (value: Buffer) => R,
    deadlineMs: number,
    maxResponse: number,
    signal: AbortSignal,
  ): Promise<R> {
    if (this.active) throw new IngestError('ADVANCED_BUSY');
    if (this.terminal) throw this.terminal;
    if (!this.canStart(deadlineMs)) throw new IngestError('ADVANCED_RESOURCE_REFUSED');
    if (signal.aborted) throw new IngestError('ADVANCED_CANCELLED');
    this.output = Buffer.alloc(0);
    this.count++;
    return new Promise<R>((resolve, reject) => {
      const abort = () => this.rejectActive(new IngestError('ADVANCED_CANCELLED'));
      const timer = setTimeout(
        () => this.rejectActive(new IngestError('ADVANCED_TIMEOUT')),
        deadlineMs,
      );
      this.active = { parse, resolve, reject, timer, abort, signal, maxResponse };
      signal.addEventListener('abort', abort, { once: true });
      this.child.stdin.write(payload, (error?: Error | null) => {
        if (error) this.fail(new IngestError('ADVANCED_EXIT'));
      });
    });
  }

  private stdout(value: Buffer): void {
    if (this.retiring) return;
    if (!this.active) {
      this.fail(new IngestError('ADVANCED_PROTOCOL_INVALID'));
      return;
    }
    if (this.output.length + value.length > this.active.maxResponse) {
      this.fail(new IngestError('ADVANCED_PROTOCOL_INVALID'));
      return;
    }
    this.output = Buffer.concat([this.output, value]);
    const newline = this.output.indexOf(0x0a);
    if (newline < 0) return;
    if (newline !== this.output.length - 1) {
      this.fail(new IngestError('ADVANCED_PROTOCOL_INVALID'));
      return;
    }
    const frame = this.output;
    this.output = Buffer.alloc(0);
    const current = this.active;
    this.active = undefined;
    clearTimeout(current.timer);
    current.signal.removeEventListener('abort', current.abort);
    try {
      const parsed = current.parse(frame);
      // Observe a same-turn child crash or extra frame before publishing success.
      setImmediate(() => (this.terminal ? current.reject(this.terminal) : current.resolve(parsed)));
    } catch {
      const error = new IngestError('ADVANCED_PROTOCOL_INVALID');
      this.terminal = error;
      this.failCurrent(current, error);
    }
  }

  private stderr(value: Buffer): void {
    this.stderrBytes += value.length;
    // Never log stderr: parser diagnostics may contain untrusted source text.
    if (this.stderrBytes > MAX_STDERR) this.fail(new IngestError('ADVANCED_PROTOCOL_INVALID'));
  }

  private rejectActive(error: IngestError): void {
    this.terminal = error;
    const current = this.active;
    this.active = undefined;
    this.output = Buffer.alloc(0);
    if (current) this.failCurrent(current, error);
  }

  private fail(error: IngestError): void {
    this.terminal ??= error;
    const current = this.active;
    this.active = undefined;
    this.output = Buffer.alloc(0);
    if (current) this.failCurrent(current, this.terminal);
  }

  private failCurrent(current: Active, error: IngestError): void {
    clearTimeout(current.timer);
    current.signal.removeEventListener('abort', current.abort);
    current.reject(error);
  }
}
