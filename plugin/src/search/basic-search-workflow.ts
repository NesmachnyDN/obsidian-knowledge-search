import {
  StandaloneError,
  type SearchRequest,
  type SearchResponse,
  type EvidenceHit,
} from '../standalone/contracts';
import type { Engine } from './retained-chat-contracts';
import type { BasicRequestOwner } from './basic-request-owner';
import { parseSearch } from './search-input';
import { failure, type ApiResult } from './controller-result';
import type { NavigationAuthority } from './navigation';
import type { UiState } from './status';

type BasicSearchPort = Readonly<{
  admit(): string | undefined;
  reset(state: UiState, reserve: (revision: number) => void): number;
  ownsRevision(revision: number): boolean;
  emit(): void;
  pumpAllowed(): boolean;
  engine(): Engine | undefined;
  revision(): number;
  disposed(): boolean;
  enabled(): boolean;
  observeSource(): boolean;
  publish(state: UiState): void;
  response(): SearchResponse | null;
  navigationTransition(): boolean;
  navigate(hit: EvidenceHit, authority?: NavigationAuthority): Promise<void>;
  message(error: string): void;
}>;

/** Basic request and navigation composition using the single lexical owner.
 * The controller retains cross-channel reset and shared admission. */
export class BasicSearchWorkflow {
  constructor(
    private readonly basic: BasicRequestOwner,
    private readonly host: BasicSearchPort,
  ) {}
  async search(input: unknown): Promise<ApiResult<SearchResponse>> {
    let request: SearchRequest;
    try {
      request = parseSearch(input);
    } catch {
      return failure('INVALID_REQUEST');
    }
    const denied = this.host.admit();
    if (denied !== undefined) return failure(denied);
    let revision!: number;
    const result = new Promise<ApiResult<SearchResponse>>((resolve) => {
      revision = this.host.reset(
        { phase: 'searching', message: 'Verifying original sources…', response: null },
        (owned) => {
          this.basic.reserveAt(owned, request, resolve);
        },
      );
    });
    if (this.host.ownsRevision(revision)) this.host.emit();
    return result;
  }
  async pump(): Promise<void> {
    if (!this.host.pumpAllowed()) return;
    return this.basic.executePending({
      admitted: (revision) =>
        !this.host.disposed() && revision === this.host.revision() && !!this.host.engine(),
      search: (request) => this.host.engine()!.search(request),
      current: (revision) =>
        this.host.observeSource() && revision === this.host.revision() && !this.host.disposed(),
      publish: (state) => {
        this.host.publish(state);
      },
      pump: () => {
        void this.pump();
      },
    });
  }
  async open(index: number, expected?: EvidenceHit): Promise<ApiResult<null>> {
    const hit = this.host.response()?.hits[index];
    if (
      this.host.navigationTransition() ||
      !this.host.enabled() ||
      !hit ||
      !Number.isInteger(index) ||
      (expected && JSON.stringify(expected) !== JSON.stringify(hit))
    )
      return failure('NAVIGATION_REJECTED');
    const revision = this.host.revision();
    try {
      await this.host.navigate(structuredClone(hit));
      return this.host.disposed() || this.host.revision() !== revision
        ? failure('SUPERSEDED')
        : { apiVersion: 1, ok: true, value: null };
    } catch {
      return this.navigationFailure(revision);
    }
  }
  async openRelatedCard(
    index: number,
    cardIndex: number,
    expected?: EvidenceHit,
  ): Promise<ApiResult<null>> {
    const hit = this.host.response()?.hits[index],
      engine = this.host.engine(),
      revision = this.host.revision();
    const ref = hit?.linkedCards?.[cardIndex];
    if (
      this.host.navigationTransition() ||
      !this.host.enabled() ||
      !hit ||
      !ref ||
      !engine?.verifyRelatedCard ||
      !Number.isInteger(index) ||
      !Number.isInteger(cardIndex) ||
      (expected && JSON.stringify(expected) !== JSON.stringify(hit))
    )
      return failure('NAVIGATION_REJECTED');
    const exact = structuredClone(hit),
      card = structuredClone(ref);
    const current = () => {
      if (
        this.host.disposed() ||
        this.host.revision() !== revision ||
        this.host.engine() !== engine ||
        this.host.navigationTransition()
      )
        throw new StandaloneError('NAVIGATION_REJECTED');
    };
    try {
      current();
      const target = await engine.verifyRelatedCard(exact, card);
      current();
      await this.host.navigate(target, {
        current,
        verify: async () => {
          current();
          await engine.verifyRelatedCard!(exact, card);
          current();
        },
      });
      current();
      return { apiVersion: 1, ok: true, value: null };
    } catch {
      return this.navigationFailure(revision);
    }
  }
  private navigationFailure(revision: number): ApiResult<null> {
    if (this.host.disposed() || this.host.revision() !== revision) return failure('SUPERSEDED');
    this.host.message('NAVIGATION_REJECTED');
    return failure('NAVIGATION_REJECTED');
  }
}
