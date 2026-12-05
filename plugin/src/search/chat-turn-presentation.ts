import type { ChatViewSession, ChatTurnView } from './chat-view-session';
import type {
  SearchController,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
  RetainedChatClassificationDraft,
  RetainedChatGenerationPreview,
} from './controller';
import type { ChatDom } from './chat-layout';
import type { SearchSettings } from './settings';
import { coverageDescription, type Translate } from './chat-presentation';
import {
  renderDraft,
  renderPreview,
  renderRetrievedSources,
  renderCredentialPrompt,
} from './chat-turn-render';

type TurnController = Pick<
  SearchController,
  | 'bindRetainedGenerationCredential'
  | 'createRetainedChatClassificationDraft'
  | 'attestRetainedChatClassification'
  | 'prepareRetainedChatGeneration'
  | 'confirmRetainedChatGeneration'
>;
type TurnSession = Pick<
  ChatViewSession,
  'currentPhase' | 'projectedHistory' | 'setPhase' | 'setOwner'
>;
type TurnPresentationPort = Readonly<{
  work(): HTMLElement;
  coverage(): HTMLElement | undefined;
  generationSettings(): SearchSettings['ai']['generation'];
  presentation(): Parameters<ChatViewSession['setPhase']>[1];
  live(generation: number, session: RetainedChatSessionOwner): boolean;
  retireTurn(): void;
  tell(text: string): void;
  error(code: string): void;
  failure(error: unknown): void;
  refreshHistory(
    generation: number,
    session: RetainedChatSessionOwner,
    coverage: string,
    priorIds: ReadonlySet<string>,
  ): Promise<void>;
  focusQuestion(): void;
}>;

/** Staged per-turn presentation. All authority and mutable UI/session state
 * remain in the controller, ChatViewSession and the owning ItemView. */
export class ChatTurnPresentation {
  constructor(
    private readonly controller: TurnController,
    private readonly chat: TurnSession,
    private readonly ui: ChatDom,
    private readonly t: Translate,
    private readonly view: TurnPresentationPort,
  ) {}
  showRetrieved(
    view: ChatTurnView,
    question: string,
    limit: number,
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
  ): void {
    const coverage = view.scope.coverage;
    if (!view.response.hits.length) {
      this.view.retireTurn();
      if (this.view.coverage())
        this.view.coverage()!.textContent = coverageDescription(coverage, 0, limit, this.t);
      this.view.error('INSUFFICIENT_EVIDENCE');
      return;
    }
    if (this.view.coverage())
      this.view.coverage()!.textContent = coverageDescription(
        coverage,
        view.response.hits.length,
        limit,
        this.t,
      );
    this.view.tell('');
    const work = this.view.work();
    work.replaceChildren();
    renderRetrievedSources(work, view.response.hits, question, this.ui, this.t);
    this.chat.setPhase('retrieved', this.view.presentation());
    const pref = this.view.generationSettings();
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
    const password = renderCredentialPrompt(work, this.ui, this.t);
    this.ui
      .button(
        work,
        this.t('Review data for AI answer', 'Проверить данные для ответа ИИ'),
        () => {
          if (this.chat.currentPhase !== 'retrieved' || !this.view.live(generation, session))
            return;
          const token = password.value;
          password.value = '';
          this.chat.setPhase('working', this.view.presentation());
          work.replaceChildren();
          this.view.tell(this.t('Preparing data for review…', 'Подготовка данных к проверке…'));
          void this.classify(generation, session, owner, token);
        },
        () => this.view.live(generation, session),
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
      if (!this.view.live(generation, session)) return;
      const draft = this.controller.createRetainedChatClassificationDraft(session, owner, stamp);
      if (!this.view.live(generation, session)) return;
      this.showDraft(generation, session, owner, draft);
    } catch (error) {
      if (this.view.live(generation, session)) this.view.failure(error);
    }
  }
  private showDraft(
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    draft: RetainedChatClassificationDraft,
  ): void {
    const work = this.view.work(),
      t = this.t;
    work.replaceChildren();
    this.chat.setPhase('classifying', this.view.presentation());
    this.view.tell('');
    const controls = renderDraft(work, draft, this.ui, t);
    this.ui
      .button(
        work,
        t('Review request', 'Просмотреть запрос'),
        () => {
          if (this.chat.currentPhase !== 'classifying' || !this.view.live(generation, session))
            return;
          if (controls.some((c) => !c.select.value)) {
            this.view.tell(
              t('Choose a category for each item.', 'Укажите категорию каждого элемента.'),
            );
            return;
          }
          this.chat.setPhase('working', this.view.presentation());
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
            if (this.view.live(generation, session)) this.view.failure(error);
            return;
          }
          work.replaceChildren();
          this.view.tell(t('Preparing request for review…', 'Подготовка запроса к просмотру…'));
          void this.prepare(generation, session, owner, next);
        },
        () => this.view.live(generation, session),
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
      if (!this.view.live(generation, session)) return;
      const work = this.view.work(),
        t = this.t;
      work.replaceChildren();
      this.chat.setPhase('preview', this.view.presentation());
      this.view.tell('');
      renderPreview(work, preview, this.ui, t);
      this.ui
        .button(
          work,
          t('Send once', 'Отправить один раз'),
          () => {
            if (this.chat.currentPhase !== 'preview' || !this.view.live(generation, session))
              return;
            const priorIds = new Set(this.chat.projectedHistory.map((turn) => turn.id));
            this.chat.setPhase('working', this.view.presentation());
            work.replaceChildren();
            this.view.tell(t('Generating…', 'Генерация…'));
            void this.confirm(generation, session, owner, preview, priorIds, t);
          },
          () => this.view.live(generation, session),
        )
        .addClass('oks-chat-primary');
    } catch (error) {
      if (this.view.live(generation, session)) this.view.failure(error);
    }
  }
  private async confirm(
    generation: number,
    session: RetainedChatSessionOwner,
    owner: RetainedChatTurnOwner,
    preview: RetainedChatGenerationPreview,
    priorIds: ReadonlySet<string>,
    t: Translate,
  ): Promise<void> {
    try {
      const result = await this.controller.confirmRetainedChatGeneration(session, owner, preview);
      if (!this.view.live(generation, session)) return;
      if (!result.ok) {
        this.view.retireTurn();
        this.view.error(result.error);
        return;
      }
      this.chat.setOwner(undefined);
      await this.view.refreshHistory(
        generation,
        session,
        this.view.coverage()?.textContent ?? '',
        priorIds,
      );
      if (this.view.live(generation, session)) {
        this.view.retireTurn();
        this.view.tell(t('Answer ready.', 'Ответ готов.'));
        this.view.focusQuestion();
      }
    } catch (error) {
      if (this.view.live(generation, session)) this.view.failure(error);
    }
  }
}
