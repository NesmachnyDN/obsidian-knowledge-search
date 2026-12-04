import type {
  CompletedChatTurn,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
  SearchController,
  uiRequest,
} from './controller';
import { StandaloneError } from '../standalone/contracts';
import { NativeChatStateMachine } from './chat-native-state';

export type ChatPhase = 'idle' | 'working' | 'retrieved' | 'classifying' | 'preview';

export type ChatTurnView = Extract<
  Awaited<ReturnType<SearchController['readRetainedChatTurn']>>,
  { ok: true }
>['value'];

type Presentation = Readonly<{
  clearPrior(): void;
  resetScope(): void;
  clearWork(): void;
  clearTranscript(): void;
  setPhase(phase: ChatPhase): void;
  setSendEnabled(enabled: boolean): void;
}>;

type RetrievalPresentation = Presentation &
  Readonly<{
    disposed(): boolean;
    question(): string;
    request(question: string): ReturnType<typeof uiRequest>;
    clearCoverage(): void;
    searching(): void;
    retrieved(
      view: ChatTurnView,
      question: string,
      limit: number,
      generation: number,
      session: RetainedChatSessionOwner,
      owner: RetainedChatTurnOwner,
    ): void;
    error(code: string): void;
    failure(error: unknown): void;
  }>;

/**
 * Owns only ephemeral ItemView coordination. The controller remains the
 * authority for retained sessions, turns, credentials, and history.
 */
export class ChatViewSession {
  readonly state = new NativeChatStateMachine();
  private session?: RetainedChatSessionOwner;
  private owner?: RetainedChatTurnOwner;
  private history: readonly CompletedChatTurn[] = [];
  private readonly coverage = new Map<string, string>();
  private timer?: ReturnType<typeof setTimeout>;
  private reading = false;
  private revision = 0;
  private generationId: string | null = null;
  private configKey = '';
  private settingsKey = '';
  private phase: ChatPhase = 'idle';

  constructor(
    private readonly controller: Pick<
      SearchController,
      | 'sourceAuthorityRevision'
      | 'sourceAuthorityCurrent'
      | 'sourceIdentityCurrent'
      | 'status'
      | 'openRetainedChatSession'
      | 'closeRetainedChatSession'
      | 'cancelRetainedChatTurn'
      | 'readRetainedChatHistory'
      | 'readVerifiedRetainedChatHistory'
      | 'startRetainedChatTurn'
      | 'readRetainedChatTurn'
    >,
    private readonly fingerprint: () => string,
    private readonly settingsFingerprint: () => string,
    private readonly enabled: () => boolean,
    private readonly paused: () => boolean,
  ) {}

  get currentSession(): RetainedChatSessionOwner | undefined {
    return this.session;
  }
  get currentOwner(): RetainedChatTurnOwner | undefined {
    return this.owner;
  }
  get currentPhase(): ChatPhase {
    return this.phase;
  }
  get projectedHistory(): readonly CompletedChatTurn[] {
    return this.history;
  }
  get historyCoverage(): ReadonlyMap<string, string> {
    return this.coverage;
  }
  get readingHistory(): boolean {
    return this.reading;
  }
  set readingHistory(reading: boolean) {
    this.reading = reading;
  }
  setOwner(owner: RetainedChatTurnOwner | undefined): void {
    this.owner = owner;
  }
  setPhase(phase: ChatPhase, presentation: Presentation): void {
    this.phase = phase;
    presentation.setPhase(phase);
  }
  pin(): void {
    this.revision = this.controller.sourceAuthorityRevision();
    this.generationId = this.controller.status().generationId;
    this.configKey = this.fingerprint();
    this.settingsKey = this.settingsFingerprint();
  }
  contextCurrent(): boolean {
    return (
      this.generationId === this.controller.status().generationId &&
      this.configKey === this.fingerprint() &&
      this.settingsKey === this.settingsFingerprint() &&
      this.enabled() &&
      !this.paused()
    );
  }
  authorityCurrent(): boolean {
    return this.controller.sourceAuthorityCurrent(this.revision) && this.contextCurrent();
  }
  sourceIdentityCurrent(): boolean {
    return this.controller.sourceIdentityCurrent(this.revision);
  }
  live(generation: number, session: RetainedChatSessionOwner, disposed: boolean): boolean {
    return (
      !disposed &&
      this.state.current(generation) &&
      this.session === session &&
      this.authorityCurrent()
    );
  }
  open(): RetainedChatSessionOwner {
    return (this.session ??= this.controller.openRetainedChatSession());
  }
  retireTurn(presentation: Presentation): void {
    this.state.retireTurn();
    presentation.clearPrior();
    const owner = this.owner;
    this.owner = undefined;
    this.clearWork(presentation);
    if (owner && this.session) this.controller.cancelRetainedChatTurn(this.session, owner);
    if (this.reading) {
      this.reading = false;
      const session = this.session;
      this.session = undefined;
      this.clearHistory(presentation);
      if (session) this.controller.closeRetainedChatSession(session);
    }
    presentation.setSendEnabled(true);
  }
  reset(clearScope: boolean, presentation: Presentation): void {
    this.retireTurn(presentation);
    const session = this.session;
    this.session = undefined;
    this.clearHistory(presentation);
    if (session) this.controller.closeRetainedChatSession(session);
    if (clearScope) {
      this.state.retire();
      presentation.resetScope();
    }
  }
  clearHistory(presentation: Pick<Presentation, 'clearTranscript'>): void {
    this.history = [];
    this.coverage.clear();
    presentation.clearTranscript();
  }
  replaceHistory(
    history: readonly CompletedChatTurn[],
    presentation: Pick<Presentation, 'clearTranscript'>,
  ): void {
    this.history = [];
    presentation.clearTranscript();
    this.history = history;
    const ids = new Set(history.map((turn) => turn.id));
    for (const id of this.coverage.keys()) if (!ids.has(id)) this.coverage.delete(id);
  }
  rejectHistory(presentation: Pick<Presentation, 'clearTranscript'>): void {
    this.history = [];
    presentation.clearTranscript();
    this.coverage.clear();
  }
  setCoverage(id: string, coverage: string): void {
    if (coverage) this.coverage.set(id, coverage);
  }
  async refreshHistory(
    generation: number,
    session: RetainedChatSessionOwner,
    coverage: string,
    priorIds: ReadonlySet<string>,
    presentation: Presentation & { disposed(): boolean; error(code: string): void; render(): void },
  ): Promise<void> {
    this.reading = true;
    const verified = await this.controller.readVerifiedRetainedChatHistory(session);
    if (!this.live(generation, session, presentation.disposed())) return;
    this.reading = false;
    if (!verified.ok) {
      this.rejectHistory(presentation);
      this.retireTurn(presentation);
      presentation.error(verified.error);
      return;
    }
    this.replaceHistory(verified.value, presentation);
    const latest = this.projectedHistory.filter((turn) => !priorIds.has(turn.id));
    if (latest.length === 1) this.setCoverage(latest[0]!.id, coverage);
    presentation.render();
  }
  reconcileHistory(presentation: Presentation): boolean {
    if (!this.session || !this.history.length) return true;
    try {
      const ids = this.controller.readRetainedChatHistory(this.session).map((turn) => turn.id);
      if (ids.length === this.history.length && ids.every((id, i) => id === this.history[i]?.id))
        return true;
      this.history = [];
      for (const id of this.coverage.keys()) if (!ids.includes(id)) this.coverage.delete(id);
      presentation.clearTranscript();
      if (this.phase !== 'working') this.retireTurn(presentation);
      return false;
    } catch {
      this.reset(true, presentation);
      return false;
    }
  }
  private clearWork(presentation: Presentation): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    presentation.clearWork();
    this.setPhase('idle', presentation);
  }
  async retrieve(presentation: RetrievalPresentation): Promise<void> {
    if (presentation.disposed() || this.phase !== 'idle') return;
    if (!this.authorityCurrent()) {
      presentation.error('NOT_READY');
      return;
    }
    const question = presentation.question();
    let generation = this.state.snapshot().generation;
    try {
      if (!question.trim()) throw new StandaloneError('QUERY_INVALID');
      const { requestId, query, limit, matchMode } = presentation.request(question);
      const session = this.open();
      const begun = this.state.begin();
      generation = begun.generation;
      const { selector, priorQuestionIds } = begun;
      presentation.clearCoverage();
      this.setPhase('working', presentation);
      presentation.setSendEnabled(false);
      presentation.searching();
      const turn = this.controller.startRetainedChatTurn(
        session,
        selector,
        { requestId, query, limit, matchMode },
        priorQuestionIds,
      );
      this.owner = turn.owner;
      this.timer = setTimeout(() => {
        if (
          this.state.current(generation) &&
          this.session === session &&
          !presentation.disposed()
        ) {
          if (!this.authorityCurrent()) {
            this.reset(true, presentation);
            this.pin();
          } else this.retireTurn(presentation);
          presentation.error('TIMEOUT');
        }
      }, 30_000);
      const result = await turn.result;
      if (!this.live(generation, session, presentation.disposed())) return;
      if (!result.ok) {
        this.retireTurn(presentation);
        presentation.error(result.error);
        return;
      }
      const view = await this.controller.readRetainedChatTurn(session, turn.owner);
      if (!this.live(generation, session, presentation.disposed())) return;
      if (!view.ok) {
        this.retireTurn(presentation);
        presentation.error(view.error);
        return;
      }
      presentation.retrieved(view.value, question, limit, generation, session, turn.owner);
    } catch (error) {
      if (!presentation.disposed() && this.state.current(generation)) presentation.failure(error);
    }
  }
}
