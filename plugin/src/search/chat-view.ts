import { getLanguage, ItemView, type WorkspaceLeaf } from 'obsidian';
import { ProviderFailure } from '../ai/contracts';
import { StandaloneError } from '../standalone/contracts';
import type { ScopeSelector } from '../standalone/chat-scope';
import { ChatViewSession, type ChatPhase } from './chat-view-session';
import { appliedChatScope, manualChatScope } from './chat-native-scope';
import { uiRequest, type RetainedChatSessionOwner, type SearchController } from './controller';
import { settingsLocale } from './settings-i18n';
import type { SearchSettings } from './settings';
import {
  buildScopeForm,
  buildComposer,
  buildChatHeader,
  buildChatScopePanel,
  buildChatStream,
  renderScopeDetails,
  ChatDom,
  type ScopeFormValues,
} from './chat-layout';
import { chatError, scopeDescription, type Translate } from './chat-presentation';

import { ChatTurnPresentation } from './chat-turn-presentation';

import { renderChatHistory } from './chat-history-render';

export const CHAT_VIEW = 'oks-native-chat';

const code = (error: unknown): string =>
  error instanceof ProviderFailure || error instanceof StandaloneError ? error.code : 'NOT_READY';

export class ChatView extends ItemView {
  private readonly chat: ChatViewSession;
  private readonly turnPresentation: ChatTurnPresentation;
  private unsubscribe?: () => void;
  private disposed = true;
  private t: Translate = (en, ru) => (settingsLocale(getLanguage()) === 'ru' ? ru : en);
  private readonly ui = new ChatDom((node) => !this.disposed && this.contentEl.contains(node));
  private scopeLabel?: HTMLElement;
  private scopePanel?: HTMLDetailsElement;
  private scopeInfo?: HTMLElement;
  private coverage?: HTMLElement;
  private message?: HTMLElement;
  private work?: HTMLElement;
  private transcript?: HTMLElement;
  private question?: HTMLTextAreaElement;
  private topK?: HTMLInputElement;
  private match?: HTMLSelectElement;
  private send?: HTMLButtonElement;
  private cancel?: HTMLButtonElement;
  private empty?: HTMLElement;
  constructor(
    leaf: WorkspaceLeaf,
    private readonly controller: SearchController,
    private readonly settings: () => SearchSettings,
    private readonly openSettings: () => void,
  ) {
    super(leaf);
    this.chat = new ChatViewSession(
      controller,
      () => this.fingerprint(),
      () => String(this.settings().propertiesEnabled),
      () => this.settings().enabled,
      () => this.settings().paused,
    );
    this.turnPresentation = new ChatTurnPresentation(controller, this.chat, this.ui, this.t, {
      work: () => this.work!,
      coverage: () => this.coverage,
      generationSettings: () => this.settings().ai.generation,
      presentation: () => this.presentation(),
      live: (generation, session) => this.live(generation, session),
      retireTurn: () => this.retireTurn(),
      tell: (text) => this.tell(text),
      error: (code) => this.tellError(code),
      failure: (error) => this.failure(error),
      refreshHistory: (generation, session, coverage, priorIds) =>
        this.refreshHistory(generation, session, coverage, priorIds),
      focusQuestion: () => this.question?.focus(),
    });
  }
  private get session(): RetainedChatSessionOwner | undefined {
    return this.chat.currentSession;
  }
  getViewType(): string {
    return CHAT_VIEW;
  }
  getDisplayText(): string {
    return this.t('OKS Chat', 'Чат OKS');
  }
  getIcon(): string {
    return 'messages-square';
  }
  private tell(text: string): void {
    if (this.message) {
      this.message.textContent = text;
      this.message.setAttribute('title', '');
    }
  }
  private setPhase(phase: ChatPhase): void {
    if (this.cancel) this.cancel.hidden = phase === 'idle';
    if (this.empty) this.empty.hidden = phase !== 'idle';
  }
  private tellError(error: string): void {
    this.tell(chatError(error, this.t));
    this.message?.setAttribute('title', error);
  }
  private clearWork(): void {
    for (const input of this.work?.querySelectorAll<HTMLInputElement>('input[type=password]') ?? [])
      input.value = '';
    this.work?.replaceChildren();
    if (this.coverage) this.coverage.textContent = '';
  }
  private presentation() {
    return {
      clearPrior: () => this.clearPrior(),
      resetScope: () => this.clearScopePresentation(),
      clearWork: () => this.clearWork(),
      clearTranscript: () => this.transcript?.replaceChildren(),
      setPhase: (phase: ChatPhase) => this.setPhase(phase),
      setSendEnabled: (enabled: boolean) => {
        if (this.send) this.send.disabled = !enabled;
      },
    };
  }
  private clearPrior(): void {
    for (const checkbox of this.transcript?.querySelectorAll<HTMLInputElement>(
      'input[type=checkbox]',
    ) ?? [])
      checkbox.checked = false;
  }
  private retireTurn(): void {
    this.chat.retireTurn(this.presentation());
  }
  private resetSession(clearScope: boolean): void {
    this.chat.reset(clearScope, this.presentation());
  }
  private clearScopePresentation(): void {
    if (this.scopeLabel)
      this.scopeLabel.textContent = this.t('No scope selected', 'Область поиска не выбрана');
    if (this.scopeInfo) this.scopeInfo.replaceChildren();
    if (this.scopePanel) this.scopePanel.open = true;
  }
  private fingerprint(): string {
    return JSON.stringify(this.settings().ai.generation);
  }
  private pin(): void {
    this.chat.pin();
  }
  private contextCurrent(): boolean {
    return this.chat.contextCurrent();
  }
  private authorityCurrent(): boolean {
    return this.chat.authorityCurrent();
  }
  private live(generation: number, session: RetainedChatSessionOwner): boolean {
    return this.chat.live(generation, session, this.disposed);
  }
  private failure(error: unknown): void {
    this.retireTurn();
    this.tellError(code(error));
  }
  applyHostScope(selector: ScopeSelector): void {
    if (this.disposed) return;
    this.apply(() => selector);
  }
  private apply(make: () => ScopeSelector): void {
    this.resetSession(true);
    try {
      const { selector } = this.chat.state.select(make());
      this.pin();
      if (this.scopeLabel && selector)
        this.scopeLabel.textContent = scopeDescription(selector, this.t);
      if (this.scopeInfo && selector) renderScopeDetails(this.scopeInfo, selector, this.ui, this.t);
      if (this.scopePanel) this.scopePanel.open = false;
      this.tell(this.t('Search scope applied.', 'Область поиска задана.'));
      this.question?.focus();
    } catch (error) {
      this.tellError(code(error));
    }
  }
  private scopeFromForm(values: ScopeFormValues): ScopeSelector {
    if (values[0] === 'applied-results')
      return appliedChatScope(
        this.controller.snapshot().response,
        this.controller.status().generationId,
      );
    if (values[0] === 'properties' && !this.settings().propertiesEnabled)
      throw new StandaloneError('CAPABILITY_UNAVAILABLE');
    return manualChatScope(...values);
  }
  async onOpen(): Promise<void> {
    this.cleanup();
    this.disposed = false;
    this.pin();
    const root = this.contentEl;
    const t = this.t;
    const layout = buildChatHeader(
      root,
      this.ui,
      t,
      this.getDisplayText(),
      () => {
        this.resetSession(true);
        this.question!.value = '';
        scopeForm.reset();
        this.tell('');
        scopeForm.focus();
      },
      () => {
        this.retireTurn();
        this.openSettings();
      },
    );
    const scope = buildChatScopePanel(layout, this.ui, t);
    this.scopePanel = scope.panel;
    this.scopeLabel = scope.label;
    this.scopeInfo = scope.info;
    const ui = this.ui;
    const current = (node: Node) => !this.disposed && root.contains(node);
    const scopeForm = buildScopeForm(
      scope.panel,
      ui,
      t,
      current,
      () => {
        this.resetSession(true);
        this.tell(t('Apply the search scope.', 'Примените область поиска.'));
      },
      (values) => this.apply(() => this.scopeFromForm(values)),
    );
    const stream = buildChatStream(layout, ui, t);
    this.empty = stream.empty;
    this.transcript = stream.transcript;
    this.work = stream.work;
    this.coverage = stream.coverage;
    this.mountComposer(layout, ui, t, current);
    this.unsubscribe = this.controller.subscribe(() => this.observeController());
  }
  private mountComposer(
    layout: HTMLElement,
    ui: ChatDom,
    t: Translate,
    current: (node: Node) => boolean,
  ): void {
    const composer = buildComposer(
      layout,
      ui,
      t,
      this.settings().topK,
      current,
      () => {
        this.retireTurn();
        this.tell('');
      },
      () => void this.retrieve(),
      () => {
        this.retireTurn();
        this.tell(t('Cancelled', 'Отменено'));
      },
    );
    this.question = composer.question;
    this.topK = composer.topK;
    this.match = composer.match;
    this.message = composer.message;
    this.send = composer.send;
    this.cancel = composer.cancel;
  }
  private observeController(): void {
    if (this.disposed) return;
    // A lifecycle observer cannot admit source work, but its temporary
    // admission fence must not erase a still-current chat selection.
    if (!this.chat.sourceIdentityCurrent() || !this.contextCurrent()) {
      this.resetSession(true);
      this.pin();
      this.tell(
        this.t(
          'Source or configuration changed. Reapply scope.',
          'Источники или конфигурация изменились. Примените область заново.',
        ),
      );
      return;
    }
    this.reconcileHistory();
    if (
      this.chat.currentOwner &&
      this.session &&
      this.chat.currentPhase !== 'working' &&
      !this.controller.retainedChatTurnCurrent(this.session, this.chat.currentOwner)
    ) {
      this.retireTurn();
      this.tellError('CANCELLED');
    }
  }
  private reconcileHistory(): void {
    this.chat.reconcileHistory(this.presentation());
  }
  private retrieve(): Promise<void> {
    return this.chat.retrieve({
      ...this.presentation(),
      disposed: () => this.disposed,
      question: () => this.question!.value,
      request: (question) =>
        uiRequest(
          question,
          Number(this.topK!.value),
          [],
          this.match!.value === 'literal' ? 'literal' : 'terms',
        ),
      clearCoverage: () => {
        if (this.coverage) this.coverage.textContent = '';
      },
      searching: () => this.tell(this.t('Searching sources…', 'Поиск по источникам…')),
      retrieved: (view, question, limit, generation, session, owner) =>
        this.turnPresentation.showRetrieved(view, question, limit, generation, session, owner),
      error: (code) => this.tellError(code),
      failure: (error) => this.failure(error),
    });
  }
  private async refreshHistory(
    generation: number,
    session: RetainedChatSessionOwner,
    coverage: string,
    priorIds: ReadonlySet<string>,
  ): Promise<void> {
    await this.chat.refreshHistory(generation, session, coverage, priorIds, {
      ...this.presentation(),
      disposed: () => this.disposed,
      error: (code) => this.tellError(code),
      render: () => this.renderHistory(session),
    });
  }
  private renderHistory(session: RetainedChatSessionOwner): void {
    const root = this.transcript!;
    renderChatHistory(
      root,
      this.chat.projectedHistory,
      this.chat.historyCoverage,
      this.ui,
      this.t,
      {
        selectionCurrent: (checkbox) =>
          !this.disposed && root.contains(checkbox) && this.session === session,
        selectPrior: (ids) => {
          this.retireTurn();
          this.chat.state.selectPrior(
            this.chat.projectedHistory.map((turn) => turn.id),
            ids,
          );
        },
        tooManyPrior: () =>
          this.tell(this.t('Maximum two prior questions', 'Не более двух предыдущих вопросов')),
        citationCurrent: (id) =>
          this.session === session && this.chat.projectedHistory.some((item) => item.id === id),
        openCitation: (id, claimIndex, citationIndex) => {
          if (
            this.chat.currentPhase !== 'idle' ||
            !this.authorityCurrent() ||
            this.session !== session
          )
            return;
          this.chat.readingHistory = true;
          this.chat.setPhase('working', this.presentation());
          this.send!.disabled = true;
          const generation = this.chat.state.snapshot().generation;
          void this.openCitation(generation, session, id, claimIndex, citationIndex, root);
        },
      },
    );
  }
  private async openCitation(
    generation: number,
    session: RetainedChatSessionOwner,
    id: string,
    claimIndex: number,
    citationIndex: number,
    root: HTMLElement,
  ): Promise<void> {
    try {
      const result = await this.controller.openRetainedChatCitation(
        session,
        id,
        claimIndex,
        citationIndex,
      );
      if (!this.live(generation, session)) return;
      this.chat.readingHistory = false;
      this.retireTurn();
      if (!result.ok) {
        this.chat.clearHistory({ clearTranscript: () => root.replaceChildren() });
        this.tellError(result.error);
      }
    } catch {
      if (this.live(generation, session)) this.failure(new StandaloneError('NAVIGATION_REJECTED'));
    }
  }
  private cleanup(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.resetSession(true);
    this.contentEl.replaceChildren();
  }
  async onClose(): Promise<void> {
    this.cleanup();
  }
}
