import type { SearchRequest, SearchResponse } from '../standalone/contracts';
import type { ApiResult } from './controller';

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
}
