import { StandaloneError, type SearchRequest, type SearchResponse } from '../standalone/contracts';
import { failure, type ApiResult } from './controller-result';
import { safeCode, type UiState } from './status';

type BasicExecutionPort = Readonly<{
  admitted(revision: number): boolean;
  search(request: SearchRequest): Promise<SearchResponse>;
  current(revision: number): boolean;
  publish(state: UiState): void;
  pump(): void;
}>;

type PendingBasicRequest = {
  request: SearchRequest;
  revision: number;
  resolve: (value: ApiResult<SearchResponse>) => void;
};

/** Owns the one replaceable lexical request and its admission revision. */
export class BasicRequestOwner {
  private revision = 0;
  private pending?: PendingBasicRequest;
  private active?: PendingBasicRequest;
  private lastQuery = '';

  get currentRevision(): number {
    return this.revision;
  }

  get hasPending(): boolean {
    return !!this.pending;
  }

  get isActive(): boolean {
    return !!this.active;
  }

  get query(): string {
    return this.lastQuery;
  }

  reset(superseded: ApiResult<SearchResponse>): number {
    const revision = ++this.revision;
    this.lastQuery = '';
    if (this.pending) this.pending.resolve(superseded);
    this.pending = undefined;
    return revision;
  }

  reserveAt(
    revision: number,
    request: SearchRequest,
    resolve: (value: ApiResult<SearchResponse>) => void,
  ): void {
    if (revision !== this.revision) {
      resolve({ apiVersion: 1, ok: false, error: 'SUPERSEDED' });
      return;
    }
    this.pending = { request, revision, resolve };
  }

  takePending(): PendingBasicRequest | undefined {
    const pending = this.pending;
    this.pending = undefined;
    return pending;
  }

  rejectPending(result: ApiResult<SearchResponse>): void {
    this.pending?.resolve(result);
    this.pending = undefined;
  }

  start(job: PendingBasicRequest): boolean {
    if (this.active || job.revision !== this.revision) return false;
    this.active = job;
    return true;
  }

  finish(job: PendingBasicRequest): void {
    if (this.active === job) this.active = undefined;
  }

  current(revision: number): boolean {
    return revision === this.revision;
  }

  admitLexicalResult(revision: number, request: SearchRequest, response: SearchResponse): boolean {
    if (revision !== this.revision) return false;
    this.lastQuery =
      response.status === 'ok' && response.executedMode === 'lexical' ? request.query : '';
    return true;
  }
  async executePending(host: BasicExecutionPort): Promise<void> {
    const job = this.takePending();
    if (!job) return;
    if (!host.admitted(job.revision)) {
      job.resolve(failure('SUPERSEDED'));
      return;
    }
    if (!this.start(job)) {
      job.resolve(failure('SUPERSEDED'));
      return;
    }
    let result: ApiResult<SearchResponse>;
    try {
      // Public callers must never receive references into immutable engine generations.
      const response = structuredClone(await host.search(job.request));
      result = { apiVersion: 1, ok: true, value: response };
    } catch (error) {
      result = failure(error instanceof StandaloneError ? error.code : 'INTERNAL_FAILURE');
    }
    if (!host.current(job.revision)) result = failure('SUPERSEDED');
    else {
      if (result.ok) this.admitLexicalResult(job.revision, job.request, result.value);
      host.publish(
        !result.ok
          ? { phase: 'error', message: result.error, response: null }
          : {
              phase: result.value.status === 'failed' ? 'error' : 'results',
              response: structuredClone(result.value),
              message: result.value.error
                ? safeCode(result.value.error)!
                : result.value.hits.length
                  ? 'Verified at search time; checked again on open.'
                  : 'No matching evidence.',
            },
      );
    }
    // Keep the active slot until publication finishes. A callback may have
    // superseded this result while receiving it.
    if (!host.current(job.revision)) result = failure('SUPERSEDED');
    this.finish(job);
    job.resolve(result);
    host.pump();
  }
}
