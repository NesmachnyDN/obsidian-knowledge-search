import { getLanguage, ItemView, type WorkspaceLeaf } from 'obsidian';
import { ProviderFailure } from '../ai/contracts';
import { StandaloneError } from '../standalone/contracts';
import type { ScopeSelector } from '../standalone/chat-scope';
import { NativeChatStateMachine } from './chat-native-state';
import { appliedChatScope, manualChatScope } from './chat-native-scope';
import {
  uiRequest,
  type CompletedChatTurn,
  type RetainedChatSessionOwner,
  type RetainedChatTurnOwner,
  type RetainedChatClassificationDraft,
  type SearchController,
} from './controller';
import { settingsLocale } from './settings-i18n';
import type { SearchSettings } from './settings';
import { buildScopeForm, buildComposer, ChatDom, type ScopeFormValues } from './chat-layout';
import {
  CHAT_STYLE,
  chatError,
  scopeDescription,
  coverageDescription,
  scopeDetails,
  type Translate,
} from './chat-presentation';

import { renderDraft, renderPreview } from './chat-turn-render';

export const CHAT_VIEW = 'oks-native-chat';

const code = (error: unknown): string =>
  error instanceof ProviderFailure || error instanceof StandaloneError ? error.code : 'NOT_READY';

export class ChatView extends ItemView {
  private readonly state = new NativeChatStateMachine();
  private session?: RetainedChatSessionOwner;
  private owner?: RetainedChatTurnOwner;
  private history: readonly CompletedChatTurn[] = [];
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = true;
  private sessionRead = false;
  private revision = 0;
  private generationId: string | null = null;
  private configKey = '';
  private settingsKey = '';
  private phase: 'idle' | 'working' | 'retrieved' | 'classifying' | 'preview' = 'idle';
  private t: Translate = (en, ru) => (settingsLocale(getLanguage()) === 'ru' ? ru : en);
  private readonly ui = new ChatDom((node) => !this.disposed && this.contentEl.contains(node));
  private scopeLabel?: HTMLElement;
  private scopePanel?: HTMLDetailsElement;
  private scopeInfo?: HTMLElement;
  private coverage?: HTMLElement;
  private readonly historyCoverage = new Map<string, string>();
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
  private setPhase(phase: typeof this.phase): void {
    this.phase = phase;
    if (this.cancel) this.cancel.hidden = phase === 'idle';
    if (this.empty) this.empty.hidden = phase !== 'idle';
  }
  private tellError(error: string): void {
    this.tell(chatError(error, this.t));
    this.message?.setAttribute('title', error);
  }
  private clearWork(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    for (const input of this.work?.querySelectorAll<HTMLInputElement>('input[type=password]') ?? [])
      input.value = '';
    this.work?.replaceChildren();
    if (this.coverage) this.coverage.textContent = '';
    this.setPhase('idle');
  }
  private retireTurn(): void {
    this.state.retireTurn();
    for (const checkbox of this.transcript?.querySelectorAll<HTMLInputElement>(
      'input[type=checkbox]',
    ) ?? [])
      checkbox.checked = false;
    const owner = this.owner;
    this.owner = undefined;
    this.clearWork();
    if (owner && this.session) this.controller.cancelRetainedChatTurn(this.session, owner);
    if (this.sessionRead) {
      this.sessionRead = false;
      const session = this.session;
      this.session = undefined;
      this.history = [];
      this.historyCoverage.clear();
      this.transcript?.replaceChildren();
      if (session) this.controller.closeRetainedChatSession(session);
    }
    if (this.send) this.send.disabled = false;
  }
  private resetSession(clearScope: boolean): void {
    this.retireTurn();
    const session = this.session;
    this.session = undefined;
    this.history = [];
    this.historyCoverage.clear();
    this.transcript?.replaceChildren();
    if (session) this.controller.closeRetainedChatSession(session);
    if (clearScope) {
      this.state.retire();
      if (this.scopeLabel)
        this.scopeLabel.textContent = this.t('No scope selected', 'Область поиска не выбрана');
      if (this.scopeInfo) this.scopeInfo.replaceChildren();
      if (this.scopePanel) this.scopePanel.open = true;
    }
  }
  private fingerprint(): string {
    return JSON.stringify(this.settings().ai.generation);
  }
  private pin(): void {
    this.revision = this.controller.sourceAuthorityRevision();
    this.generationId = this.controller.status().generationId;
    this.configKey = this.fingerprint();
    this.settingsKey = String(this.settings().propertiesEnabled);
  }
  private contextCurrent(): boolean {
    return (
      this.generationId === this.controller.status().generationId &&
      this.configKey === this.fingerprint() &&
      this.settingsKey === String(this.settings().propertiesEnabled) &&
      this.settings().enabled &&
      !this.settings().paused
    );
  }
  private authorityCurrent(): boolean {
    return this.controller.sourceAuthorityCurrent(this.revision) && this.contextCurrent();
  }
  private live(generation: number, session: RetainedChatSessionOwner): boolean {
    return (
      !this.disposed &&
      this.state.current(generation) &&
      this.session === session &&
      this.authorityCurrent()
    );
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
      const { selector } = this.state.select(make());
      this.pin();
      if (this.scopeLabel && selector)
        this.scopeLabel.textContent = scopeDescription(selector, this.t);
      if (this.scopeInfo && selector) {
        this.scopeInfo.replaceChildren();
        const identities = scopeDetails(selector);
        if (identities.length) {
          const details = this.ui.add(this.scopeInfo, 'details');
          this.ui.add(
            details,
            'summary',
            this.t('Selected source paths', 'Пути выбранных источников'),
          );
          const list = this.ui.add(details, 'ul', '', 'oks-chat-scope-details');
          for (const identity of identities) this.ui.add(list, 'li', identity);
        }
      }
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
    root.replaceChildren();
    root.addClass('oks-search');
    root.addClass('oks-chat');
    const t = this.t;
    this.ui.add(root, 'style', CHAT_STYLE);
    const layout = this.ui.add(root, 'div', '', 'oks-chat-layout');
    const header = this.ui.add(layout, 'header', '', 'oks-chat-header');
    this.ui.add(header, 'h2', this.getDisplayText());
    const headerActions = this.ui.add(header, 'div', '', 'oks-chat-actions');
    this.ui.button(headerActions, t('New chat', 'Новый чат'), () => {
      this.resetSession(true);
      this.question!.value = '';
      scopeForm.reset();
      this.tell('');
      scopeForm.focus();
    });
    this.ui.button(headerActions, t('Settings', 'Настройки'), () => {
      this.retireTurn();
      this.openSettings();
    });
    this.scopePanel = this.ui.add(layout, 'details', '', 'oks-chat-panel');
    this.scopePanel.open = true;
    this.scopeLabel = this.ui.add(
      this.scopePanel,
      'summary',
      t('No scope selected', 'Область поиска не выбрана'),
    );
    this.scopeInfo = this.ui.add(layout, 'section', '', 'oks-chat-scope-info');
    const ui = this.ui;
    const current = (node: Node) => !this.disposed && root.contains(node);
    const scopeForm = buildScopeForm(
      this.scopePanel,
      ui,
      t,
      current,
      () => {
        this.resetSession(true);
        this.tell(t('Apply the search scope.', 'Примените область поиска.'));
      },
      (values) => this.apply(() => this.scopeFromForm(values)),
    );
    const stream = this.ui.add(layout, 'section', '', 'oks-chat-stream');
    const empty = this.ui.add(stream, 'div', '', 'oks-chat-empty');
    this.empty = empty;
    this.ui.add(empty, 'h3', t('Ask your knowledge base', 'Задайте вопрос базе знаний'));
    this.ui.add(
      empty,
      'p',
      t(
        'Choose sources and find relevant excerpts.',
        'Выберите область поиска и найдите нужные фрагменты документов.',
      ),
    );
    this.transcript = this.ui.add(stream, 'section', '', 'oks-chat-history');
    this.work = this.ui.add(stream, 'section', '', 'oks-chat-work');
    this.coverage = this.ui.add(layout, 'p', '', 'oks-chat-coverage');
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
    this.unsubscribe = this.controller.subscribe(() => this.observeController());
  }
  private observeController(): void {
    if (this.disposed) return;
    // A lifecycle observer cannot admit source work, but its temporary
    // admission fence must not erase a still-current chat selection.
    if (!this.controller.sourceIdentityCurrent(this.revision) || !this.contextCurrent()) {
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
      this.owner &&
      this.session &&
      this.phase !== 'working' &&
      !this.controller.retainedChatTurnCurrent(this.session, this.owner)
    ) {
      this.retireTurn();
      this.tellError('CANCELLED');
    }
  }
  private reconcileHistory(): void {
    if (this.session && this.history.length)
      try {
        const ids = this.controller.readRetainedChatHistory(this.session).map((turn) => turn.id);
        if (ids.length !== this.history.length || ids.some((id, i) => id !== this.history[i]?.id)) {
          this.history = [];
          for (const id of this.historyCoverage.keys())
            if (!ids.includes(id)) this.historyCoverage.delete(id);
          this.transcript?.replaceChildren();
          if (this.phase !== 'working') this.retireTurn();
        }
      } catch {
        this.resetSession(true);
      }
  }
  private async retrieve(): Promise<void> {
    if (this.disposed || this.phase !== 'idle') return;
    if (!this.authorityCurrent()) {
      this.tellError('NOT_READY');
      return;
    }
    const question = this.question!.value;
    let generation = this.state.snapshot().generation;
    try {
      if (!question.trim()) throw new StandaloneError('QUERY_INVALID');
      const { requestId, query, limit, matchMode } = uiRequest(
        question,
        Number(this.topK!.value),
        [],
        this.match!.value === 'literal' ? 'literal' : 'terms',
      );
      this.session ??= this.controller.openRetainedChatSession();
      const session = this.session;
      const begun = this.state.begin();
      generation = begun.generation;
      const { selector, priorQuestionIds } = begun;
      if (this.coverage) this.coverage.textContent = '';
      this.setPhase('working');
      this.send!.disabled = true;
      this.tell(this.t('Searching sources…', 'Поиск по источникам…'));
      const turn = this.controller.startRetainedChatTurn(
        session,
        selector,
        { requestId, query, limit, matchMode },
        priorQuestionIds,
      );
      this.owner = turn.owner;
      this.timer = setTimeout(() => {
        if (this.state.current(generation) && this.session === session && !this.disposed) {
          if (!this.authorityCurrent()) {
            this.resetSession(true);
            this.pin();
          } else this.retireTurn();
          this.tellError('TIMEOUT');
        }
      }, 30_000);
      const result = await turn.result;
      if (!this.live(generation, session)) return;
      if (!result.ok) {
        this.retireTurn();
        this.tellError(result.error);
        return;
      }
      const view = await this.controller.readRetainedChatTurn(session, turn.owner);
      if (!this.live(generation, session)) return;
      if (!view.ok) {
        this.retireTurn();
        this.tellError(view.error);
        return;
      }
      this.showRetrieved(view.value, question, limit, generation, session, turn.owner);
    } catch (error) {
      if (!this.disposed && this.state.current(generation)) this.failure(error);
    }
  }
  private showRetrieved(
    view: Extract<
      Awaited<ReturnType<SearchController['readRetainedChatTurn']>>,
      { ok: true }
    >['value'],
    question: string,
    limit: number,
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): void {
    const coverage = view.scope.coverage;
    if (!view.response.hits.length) {
      this.retireTurn();
      if (this.coverage)
        this.coverage.textContent = coverageDescription(coverage, 0, limit, this.t);
      this.tellError('INSUFFICIENT_EVIDENCE');
      return;
    }
    if (this.coverage)
      this.coverage.textContent = coverageDescription(
        coverage,
        view.response.hits.length,
        limit,
        this.t,
      );
    this.tell('');
    const work = this.work!;
    work.replaceChildren();
    this.ui.add(work, 'h3', this.t('Found excerpts', 'Найденные фрагменты'));
    this.ui.add(work, 'p', this.t('Query: ', 'Запрос: ') + question, 'oks-chat-hint');
    for (const hit of view.response.hits) {
      const card = this.ui.add(work, 'article', '', 'oks-chat-source');
      this.ui.add(card, 'p', hit.sourceId, 'oks-chat-source-title');
      this.ui.add(card, 'p', hit.originalExcerpt);
    }
    this.setPhase('retrieved');
    const pref = this.settings().ai.generation;
    if (pref.state !== 'configured' || pref.transport !== 'local') {
      this.ui.add(
        work,
        'p',
        this.t(
          'AI answers are unavailable with the current settings. You can use the excerpts above.',
          'Ответы ИИ недоступны при текущих настройках. Найденные фрагменты доступны выше.',
        ),
      );
      return;
    }
    this.ui.add(work, 'h3', this.t('Prepare an AI answer', 'Подготовить ответ ИИ'));
    this.ui.add(
      work,
      'p',
      this.t(
        'Only public or synthetic data may be sent to the local model. Review the data before sending.',
        'Локальной модели разрешено передавать только публичные или синтетические данные. Перед отправкой проверьте содержимое.',
      ),
      'oks-chat-hint',
    );
    const password = this.ui.input(
      this.ui.field(
        work,
        this.t('Access token for this request', 'Токен доступа для этого запроса'),
      ),
      this.t('Access token', 'Токен доступа'),
      'password',
    );
    password.autocomplete = 'off';
    password.focus();
    this.ui
      .button(
        work,
        this.t('Review data for AI answer', 'Проверить данные для ответа ИИ'),
        () => {
          if (this.phase !== 'retrieved' || !this.live(generation, session)) return;
          const token = password.value;
          password.value = '';
          this.setPhase('working');
          work.replaceChildren();
          this.tell(this.t('Preparing data for review…', 'Подготовка данных к проверке…'));
          void this.classify(generation, session, owner, token);
        },
        () => this.live(generation, session),
      )
      .addClass('oks-chat-primary');
  }
  private async classify(
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    token: string,
  ): Promise<void> {
    try {
      const stamp = await this.controller.bindRetainedGenerationCredential(session, owner, token);
      if (!this.live(generation, session)) return;
      const draft = this.controller.createRetainedChatClassificationDraft(session, owner, stamp);
      if (!this.live(generation, session)) return;
      this.showDraft(generation, session, owner, draft);
    } catch (error) {
      if (this.live(generation, session)) this.failure(error);
    }
  }
  private showDraft(
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
  ): void {
    const work = this.work!,
      t = this.t;
    work.replaceChildren();
    this.setPhase('classifying');
    this.tell('');
    const controls = renderDraft(work, draft, this.ui, t);
    this.ui
      .button(
        work,
        t('Review request', 'Просмотреть запрос'),
        () => {
          if (this.phase !== 'classifying' || !this.live(generation, session)) return;
          if (controls.some((c) => !c.select.value)) {
            this.tell(t('Choose a category for each item.', 'Укажите категорию каждого элемента.'));
            return;
          }
          this.setPhase('working');
          let next = draft;
          try {
            for (const c of controls)
              next = this.controller.attestRetainedChatClassification(
                session,
                owner,
                next,
                c.id,
                c.select.value as 'synthetic' | 'public' | 'blocked',
              );
          } catch (error) {
            if (this.live(generation, session)) this.failure(error);
            return;
          }
          work.replaceChildren();
          this.tell(t('Preparing request for review…', 'Подготовка запроса к просмотру…'));
          void this.prepare(generation, session, owner, next);
        },
        () => this.live(generation, session),
      )
      .addClass('oks-chat-primary');
  }
  private async prepare(
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
  ): Promise<void> {
    try {
      const preview = await this.controller.prepareRetainedChatGeneration(session, owner, draft);
      if (!this.live(generation, session)) return;
      const work = this.work!,
        t = this.t;
      work.replaceChildren();
      this.setPhase('preview');
      this.tell('');
      renderPreview(work, preview, this.ui, t);
      this.ui
        .button(
          work,
          t('Send once', 'Отправить один раз'),
          () => {
            if (this.phase !== 'preview' || !this.live(generation, session)) return;
            const priorIds = new Set(this.history.map((turn) => turn.id));
            this.setPhase('working');
            work.replaceChildren();
            this.tell(t('Generating…', 'Генерация…'));
            void (async () => {
              try {
                const result = await this.controller.confirmRetainedChatGeneration(
                  session,
                  owner,
                  preview,
                );
                if (!this.live(generation, session)) return;
                if (!result.ok) {
                  this.retireTurn();
                  this.tellError(result.error);
                  return;
                }
                this.owner = undefined;
                await this.refreshHistory(
                  generation,
                  session,
                  this.coverage?.textContent ?? '',
                  priorIds,
                );
                if (this.live(generation, session)) {
                  this.retireTurn();
                  this.tell(t('Answer ready.', 'Ответ готов.'));
                  this.question?.focus();
                }
              } catch (error) {
                if (this.live(generation, session)) this.failure(error);
              }
            })();
          },
          () => this.live(generation, session),
        )
        .addClass('oks-chat-primary');
    } catch (error) {
      if (this.live(generation, session)) this.failure(error);
    }
  }
  private async refreshHistory(
    generation: number,
    session: RetainedChatSessionOwner,
    coverage: string,
    priorIds: ReadonlySet<string>,
  ): Promise<void> {
    this.sessionRead = true;
    const verified = await this.controller.readVerifiedRetainedChatHistory(session);
    if (!this.live(generation, session)) return;
    this.sessionRead = false;
    this.history = [];
    this.transcript?.replaceChildren();
    if (!verified.ok) {
      this.historyCoverage.clear();
      this.retireTurn();
      this.tellError(verified.error);
      return;
    }
    this.history = verified.value;
    const ids = new Set(this.history.map((turn) => turn.id));
    for (const id of this.historyCoverage.keys()) if (!ids.has(id)) this.historyCoverage.delete(id);
    const latest = this.history.filter((turn) => !priorIds.has(turn.id));
    if (latest.length === 1 && coverage) this.historyCoverage.set(latest[0]!.id, coverage);
    this.renderHistory(session);
  }
  private renderHistory(session: RetainedChatSessionOwner): void {
    const root = this.transcript!,
      t = this.t;
    root.replaceChildren();
    const prior: HTMLInputElement[] = [];
    for (const turn of this.history) {
      const card = this.ui.add(root, 'article', '', 'oks-chat-turn');
      this.ui.add(card, 'h3', turn.question);
      const coverage = this.historyCoverage.get(turn.id);
      if (coverage) this.ui.add(card, 'p', coverage, 'oks-chat-coverage');
      const label = this.ui.add(
        card,
        'label',
        t(
          'Use this question in the next request (max 2)',
          'Учесть вопрос в следующем запросе (не более 2)',
        ),
      );
      const checkbox = this.ui.add(label, 'input');
      checkbox.type = 'checkbox';
      checkbox.value = turn.id;
      prior.push(checkbox);
      checkbox.onchange = () => {
        if (this.disposed || !root.contains(checkbox) || this.session !== session) return;
        const ids = prior.filter((p) => p.checked).map((p) => p.value);
        if (ids.length > 2) {
          checkbox.checked = false;
          this.tell(t('Maximum two prior questions', 'Не более двух предыдущих вопросов'));
          return;
        }
        this.retireTurn();
        this.state.selectPrior(
          this.history.map((turn) => turn.id),
          ids,
        );
        for (const p of prior) p.checked = ids.includes(p.value);
      };
      turn.claims.forEach((claim, claimIndex) => {
        this.ui.add(
          card,
          'p',
          claim.kind === 'quotation' ? t('Quotation', 'Цитата') : t('Inference', 'Вывод'),
        );
        this.ui.add(card, 'p', claim.text);
        claim.citations.forEach((citation, citationIndex) =>
          this.ui.button(
            card,
            citation.sourceId,
            () => {
              if (this.phase !== 'idle' || !this.authorityCurrent() || this.session !== session)
                return;
              this.sessionRead = true;
              this.setPhase('working');
              this.send!.disabled = true;
              const generation = this.state.snapshot().generation;
              void (async () => {
                try {
                  const result = await this.controller.openRetainedChatCitation(
                    session,
                    turn.id,
                    claimIndex,
                    citationIndex,
                  );
                  if (!this.live(generation, session)) return;
                  this.sessionRead = false;
                  this.retireTurn();
                  if (!result.ok) {
                    this.history = [];
                    this.historyCoverage.clear();
                    root.replaceChildren();
                    this.tellError(result.error);
                  }
                } catch {
                  if (this.live(generation, session))
                    this.failure(new StandaloneError('NAVIGATION_REJECTED'));
                }
              })();
            },
            () => this.session === session && this.history.some((item) => item.id === turn.id),
          ),
        );
      });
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
