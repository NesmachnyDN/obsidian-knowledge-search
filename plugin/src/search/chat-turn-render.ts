import type { ChatTurnView } from './chat-view-session';
import type { RetainedChatClassificationDraft, RetainedChatGenerationPreview } from './controller';
import { classificationDescription, type Translate } from './chat-presentation';
import type { ChatDom } from './chat-layout';

export function renderDraft(
  work: HTMLElement,
  draft: RetainedChatClassificationDraft,
  ui: ChatDom,
  t: Translate,
) {
  ui.add(work, 'h3', t('Check data before sending', 'Проверьте данные перед отправкой'));
  ui.add(
    work,
    'p',
    t(
      'Specify the data category for each item. Private or internal material must not be sent.',
      'Укажите категорию каждого элемента. Внутренние и конфиденциальные материалы передавать нельзя.',
    ),
    'oks-chat-hint',
  );
  const controls: { id: string; select: HTMLSelectElement }[] = [];
  const item = (id: string, label: string, text: string) => {
    const card = ui.add(work, 'article', '', 'oks-chat-source');
    ui.add(card, 'p', label, 'oks-chat-source-title');
    ui.add(card, 'pre', text);
    controls.push({
      id,
      select: ui.select(
        ui.field(card, t('Data category', 'Категория данных')),
        t('Classification', 'Классификация'),
        [
          ['', t('Choose category', 'Выберите категорию')],
          ['synthetic', classificationDescription('synthetic', t)],
          ['public', classificationDescription('public', t)],
          ['blocked', classificationDescription('blocked', t)],
        ],
      ),
    });
  };
  item(draft.question.id, t('Current question', 'Текущий вопрос'), draft.question.text);
  for (const prior of draft.priorQuestions)
    item(prior.id, t('Selected prior question', 'Выбранный предыдущий вопрос'), prior.text);
  for (const evidence of draft.evidence) item(evidence.id, evidence.sourceId, evidence.excerpt);
  controls[0]?.select.focus();
  return controls;
}

export function renderPreview(
  work: HTMLElement,
  preview: RetainedChatGenerationPreview,
  ui: ChatDom,
  t: Translate,
): void {
  const heading = ui.add(
    work,
    'h3',
    t('Confirm sending to the model', 'Подтвердите отправку модели'),
  );
  heading.tabIndex = -1;
  heading.focus();
  ui.add(
    work,
    'p',
    t(
      'Nothing has been sent yet. Review the exact request and recipient.',
      'Данные ещё не отправлены. Проверьте содержимое запроса и получателя.',
    ),
  );
  ui.add(work, 'p', t('Recipient: ', 'Получатель: ') + preview.config.origin);
  ui.add(
    work,
    'p',
    t('Model: ', 'Модель: ') +
      preview.config.identity.model +
      ' · ' +
      preview.config.identity.revision,
  );
  const details = ui.add(work, 'details', '', 'oks-chat-panel');
  ui.add(details, 'summary', t('Model and request details', 'Модель и параметры запроса'));

  ui.detail(details, t('Request size (bytes): ', 'Размер запроса (байт): '), preview.inputBytes);
  ui.detail(
    details,
    t('Confirmation expires: ', 'Подтверждение действительно до: '),
    new Date(preview.expiresUnixMs).toLocaleTimeString(),
  );
  ui.detail(
    details,
    t('Output token limit: ', 'Лимит токенов ответа: '),
    preview.config.limits.maxOutputTokens,
  );
  ui.detail(
    details,
    t('Input limit (bytes): ', 'Лимит входных данных (байт): '),
    preview.config.limits.maxInputBytes,
  );
  ui.detail(
    details,
    t('Excerpt limit: ', 'Лимит фрагментов: '),
    preview.config.limits.maxCandidates,
  );
  ui.detail(details, t('Timeout (ms): ', 'Тайм-аут (мс): '), preview.config.limits.timeoutMs);
  ui.detail(
    details,
    t('Concurrent requests: ', 'Одновременных запросов: '),
    preview.config.limits.maxConcurrent,
  );
  ui.add(
    details,
    'p',
    t('Data category: ', 'Категория данных: ') +
      classificationDescription(preview.composedQuestion.classification, t),
  );
  ui.add(work, 'h3', t('Question sent to the model', 'Вопрос для модели'));
  ui.add(work, 'pre', preview.composedQuestion.text);
  ui.add(work, 'h3', t('Included data', 'Передаваемые данные'));
  for (const item of [preview.question, ...preview.priorQuestions])
    ui.add(work, 'p', classificationDescription(item.classification, t) + ' — ' + item.text);
  for (const item of preview.evidence) {
    ui.add(work, 'p', item.sourceId + ' — ' + classificationDescription(item.classification, t));
    ui.add(work, 'pre', item.excerpt);
  }
}

export function renderRetrievedSources(
  work: HTMLElement,
  hits: ChatTurnView['response']['hits'],
  question: string,
  ui: ChatDom,
  t: Translate,
): void {
  ui.add(work, 'h3', t('Found excerpts', 'Найденные фрагменты'));
  ui.add(work, 'p', t('Query: ', 'Запрос: ') + question, 'oks-chat-hint');
  for (const hit of hits) {
    const card = ui.add(work, 'article', '', 'oks-chat-source');
    ui.add(card, 'p', hit.sourceId, 'oks-chat-source-title');
    ui.add(card, 'p', hit.originalExcerpt);
  }
}

export function renderCredentialPrompt(
  work: HTMLElement,
  ui: ChatDom,
  t: Translate,
): HTMLInputElement {
  ui.add(work, 'h3', t('Prepare an AI answer', 'Подготовить ответ ИИ'));
  ui.add(
    work,
    'p',
    t(
      'Only public or synthetic data may be sent to the local model. Review the data before sending.',
      'Локальной модели разрешено передавать только публичные или синтетические данные. Перед отправкой проверьте содержимое.',
    ),
    'oks-chat-hint',
  );
  const password = ui.input(
    ui.field(work, t('Access token for this request', 'Токен доступа для этого запроса')),
    t('Access token', 'Токен доступа'),
    'password',
  );
  password.autocomplete = 'off';
  password.focus();
  return password;
}
