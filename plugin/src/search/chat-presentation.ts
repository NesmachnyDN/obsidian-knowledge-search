import type { ScopeSelector, ScopeCoverage } from '../standalone/chat-scope';
export type Translate = (en: string, ru: string) => string;

export function scopeDescription(selector: ScopeSelector, t: Translate): string {
  if (selector.mode === 'vault-wide') return t('Entire vault', 'Вся база знаний');
  switch (selector.kind) {
    case 'active-note':
      return t('Note: ', 'Заметка: ') + selector.sourceId;
    case 'editor-selection':
      return (
        t('Selected text: ', 'Выделенный текст: ') +
        selector.range.sourceId +
        ' · ' +
        t('Characters: ', 'Символы: ') +
        (selector.range.charStart + 1) +
        '–' +
        selector.range.charEnd
      );
    case 'files':
      return t('Files: ', 'Файлы: ') + selector.sourceIds.length;
    case 'folder':
      return t('Folder: ', 'Папка: ') + selector.path;
    case 'applied-results':
      return t('Search results: ', 'Результаты поиска: ') + selector.sources.length;
    case 'properties':
      return [
        t('Metadata filters', 'Фильтры метаданных'),
        ...selector.predicates.map(
          (p) =>
            p.key +
            ' ' +
            (p.operator === 'eq' ? '=' : t('contains', 'содержит')) +
            ' ' +
            JSON.stringify(p.value) +
            ' (' +
            propertyTypeDescription(p.valueType, t) +
            ')',
        ),
        ...(selector.metadata?.tag ? [t('Tag: ', 'Тег: ') + selector.metadata.tag] : []),
        ...(selector.metadata?.linkTarget
          ? [t('Link: ', 'Ссылка: ') + selector.metadata.linkTarget]
          : []),
      ].join(' · ');
  }
}
export function propertyTypeDescription(type: string, t: Translate): string {
  switch (type) {
    case 'string':
      return t('Text', 'Текст');
    case 'number':
      return t('Number', 'Число');
    case 'boolean':
      return t('True / false', 'Да / нет');
    case 'date':
      return t('Date', 'Дата');
    case 'null':
      return t('Empty', 'Пустое');
    case 'list':
      return t('List', 'Список');
    default:
      return type;
  }
}

/** Exact identities remain inspectable without placing large sets in a summary. */
export function scopeDetails(selector: ScopeSelector): readonly string[] {
  if (selector.mode === 'selected' && selector.kind === 'applied-results')
    return selector.sources.map((source) => source.sourceId);
  if (selector.mode === 'selected' && selector.kind === 'files') return selector.sourceIds;
  return [];
}

export function classificationDescription(value: string, t: Translate): string {
  switch (value) {
    case 'synthetic':
      return t('Synthetic', 'Синтетические');
    case 'public':
      return t('Public', 'Публичные');
    case 'blocked':
      return t('Do not disclose', 'Не передавать');
    default:
      return t('Unclassified or restricted', 'Не классифицировано или ограничено');
  }
}

export function coverageDescription(
  c: ScopeCoverage,
  hits: number,
  limit: number,
  t: Translate,
): string {
  return (
    t('Excerpts: ', 'Фрагменты: ') +
    hits +
    ' / ' +
    limit +
    ' · ' +
    t('Eligible sources: ', 'Доступные источники: ') +
    c.eligible +
    ' · ' +
    t('Excluded: ', 'Исключено: ') +
    c.excluded +
    ' · ' +
    t('Partial: ', 'Частично обработано: ') +
    c.partial +
    ' · ' +
    t('Unsupported formats: unknown', 'Неподдерживаемые форматы: неизвестно')
  );
}
const errorMessages: readonly (readonly [readonly string[], string, string])[] = [
  [
    ['SCOPE_EMPTY'],
    'No eligible sources in this scope. Choose another scope or check indexing.',
    'В этой области нет доступных источников. Измените область или проверьте индекс.',
  ],
  [
    ['SCOPE_UNSUPPORTED'],
    'A selected source is not supported or could not be processed. Choose supported sources.',
    'Выбранный источник не поддерживается или не обработан. Выберите доступные источники.',
  ],
  [
    ['NOT_READY'],
    'Search or model is not ready. Check index and connection status.',
    'Поиск или модель не готовы. Проверьте состояние индекса и подключения.',
  ],
  [
    ['SCOPE_INVALID'],
    'Choose and apply a valid search scope.',
    'Выберите и примените корректную область поиска.',
  ],
  [
    ['SCOPE_CHANGED', 'SOURCE_STALE'],
    'Sources changed. Apply the search scope again.',
    'Источники изменились. Примените область поиска заново.',
  ],
  [
    ['QUERY_INVALID', 'INVALID_REQUEST'],
    'Check the question and search settings.',
    'Проверьте вопрос и параметры поиска.',
  ],
  [
    ['INSUFFICIENT_EVIDENCE'],
    'No matching excerpts. Try different wording or change the search scope.',
    'Подходящие фрагменты не найдены. Измените формулировку или область поиска.',
  ],
  [['CANCELLED', 'SUPERSEDED'], 'Request cancelled.', 'Запрос отменён.'],
  [['TIMEOUT'], 'The request timed out. Try again.', 'Время ожидания истекло. Повторите запрос.'],
  [
    ['FORBIDDEN'],
    'The model service refused access. Check token permissions.',
    'Сервис модели отказал в доступе. Проверьте права токена.',
  ],
  [
    ['DISCLOSURE_DENIED'],
    'The selected data cannot be sent to the model.',
    'Передача выбранных данных модели запрещена.',
  ],
  [['UNAUTHENTICATED'], 'Check the access token.', 'Проверьте токен доступа.'],
  [
    ['RATE_LIMITED', 'QUOTA_EXCEEDED'],
    'The model request limit was reached.',
    'Достигнут лимит запросов к модели.',
  ],
  [
    ['NETWORK', 'SERVER_ERROR'],
    'The model service is unavailable. Try again.',
    'Сервис модели недоступен. Повторите запрос.',
  ],
  [
    ['LIMIT_EXCEEDED', 'SOURCE_LIMIT'],
    'The request exceeds a supported limit. Reduce the scope or number of excerpts.',
    'Превышено допустимое ограничение. Уменьшите область или число фрагментов.',
  ],
  [
    ['CAPABILITY_UNAVAILABLE', 'DISABLED', 'CONFIG_INVALID', 'ENDPOINT_DENIED', 'MODEL_MISMATCH'],
    'This feature is unavailable. Check the settings.',
    'Функция недоступна. Проверьте настройки.',
  ],
  [
    ['BUSY'],
    'Another operation is in progress. Try again.',
    'Выполняется другая операция. Повторите запрос.',
  ],
  [
    ['NAVIGATION_REJECTED'],
    'The source could not be opened safely. Search again.',
    'Не удалось безопасно открыть источник. Повторите поиск.',
  ],
];

export function chatError(code: string, t: Translate): string {
  const match = errorMessages.find(([codes]) => codes.includes(code));
  return match
    ? t(match[1], match[2])
    : t(
        'The request could not be completed. Check the settings or try again.',
        'Не удалось выполнить запрос. Проверьте настройки или повторите попытку.',
      );
}

// Scoped to this view; theme tokens are provided by Obsidian.
export const CHAT_STYLE = `
.oks-chat .oks-chat-layout{display:flex;flex-direction:column;gap:12px;height:100%;min-height:0;overflow:auto;max-width:960px;margin:0 auto}
.oks-chat .oks-chat-header,.oks-chat .oks-chat-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.oks-chat .oks-chat-header{justify-content:space-between;flex-shrink:0}
.oks-chat .oks-chat-layout>.oks-chat-panel{flex-shrink:0}
.oks-chat .oks-chat-scope-info{flex-shrink:0;min-width:0;overflow-wrap:anywhere}
.oks-chat .oks-chat-scope-details{max-height:160px;overflow:auto;overflow-wrap:anywhere}
.oks-chat .oks-chat-coverage{flex-shrink:0;overflow-wrap:anywhere;color:var(--text-muted);font-size:var(--font-ui-small)}
.oks-chat .oks-chat-coverage:empty,.oks-chat .oks-chat-scope-info:empty{display:none}
.oks-chat h2,.oks-chat h3,.oks-chat p{margin:0}
.oks-chat .oks-chat-header h2{font-size:var(--font-ui-large);font-weight:600}
.oks-chat .oks-chat-panel,.oks-chat .oks-chat-composer{border:1px solid var(--background-modifier-border);border-radius:var(--radius-m,8px);padding:12px;background:var(--background-primary)}
.oks-chat .oks-chat-panel summary,.oks-chat .oks-chat-options summary{cursor:pointer;overflow-wrap:anywhere;color:var(--text-normal)}
.oks-chat .oks-chat-scope-form{display:grid;gap:10px;margin-top:12px}
.oks-chat .oks-chat-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:10px}
.oks-chat .oks-chat-field{display:flex;flex-direction:column;gap:5px;min-width:0;font-size:var(--font-ui-small);color:var(--text-muted)}
.oks-chat .oks-chat-field input:not([type=checkbox]),.oks-chat .oks-chat-field select,.oks-chat .oks-chat-field textarea{width:100%;min-width:0;max-width:100%;box-sizing:border-box}
.oks-chat [hidden]{display:none!important}
.oks-chat .oks-chat-hint,.oks-chat .oks-chat-status{font-size:var(--font-ui-small);color:var(--text-muted);overflow-wrap:anywhere}
.oks-chat .oks-chat-stream{flex:1;min-height:80px;overflow:auto;display:flex;flex-direction:column;gap:16px;padding:4px 2px}
.oks-chat .oks-chat-layout:not(:has(.oks-chat-work:not(:empty),.oks-chat-history:not(:empty),.oks-chat-coverage:not(:empty))) .oks-chat-empty{display:flex}
.oks-chat .oks-chat-empty{display:none;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;flex:1;padding:20px;color:var(--text-muted)}
.oks-chat .oks-chat-empty h3{color:var(--text-normal);font-size:var(--font-ui-large)}
.oks-chat .oks-chat-work,.oks-chat .oks-chat-history{display:flex;flex-direction:column;gap:10px}
.oks-chat .oks-chat-work:empty,.oks-chat .oks-chat-history:empty,.oks-chat .oks-chat-status:empty{display:none}
.oks-chat .oks-chat-source,.oks-chat .oks-chat-turn{display:flex;flex-direction:column;gap:8px;border:1px solid var(--background-modifier-border);border-radius:var(--radius-m,8px);padding:12px;min-width:0}
.oks-chat .oks-chat-work p,.oks-chat .oks-chat-turn p{overflow-wrap:anywhere}
.oks-chat .oks-chat-source-title{font-weight:600;font-size:var(--font-ui-small);overflow-wrap:anywhere}
.oks-chat pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;padding:8px;background:var(--background-secondary);border-radius:var(--radius-s,4px);font:inherit}
.oks-chat .oks-chat-composer{display:flex;flex-direction:column;gap:10px;flex-shrink:0}
.oks-chat .oks-chat-question{width:100%;box-sizing:border-box;min-height:72px;max-height:180px;resize:vertical;font:inherit}
.oks-chat .oks-chat-actions button{white-space:normal;height:auto;min-height:30px}
.oks-chat .oks-chat-primary{background:var(--interactive-accent);color:var(--text-on-accent)}
.oks-chat .oks-chat-primary:hover{background:var(--interactive-accent-hover)}
.oks-chat .oks-chat-work button,.oks-chat .oks-chat-history button{align-self:flex-start;max-width:100%;white-space:normal;height:auto;overflow-wrap:anywhere}
.oks-chat button:focus-visible,.oks-chat summary:focus-visible,.oks-chat input:focus-visible,.oks-chat select:focus-visible,.oks-chat textarea:focus-visible{outline:2px solid var(--interactive-accent);outline-offset:2px}
.oks-chat .oks-chat-options[open] .oks-chat-fields{margin-top:8px}
`;
