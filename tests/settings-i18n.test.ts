import catalog from '../plugin/src/search/settings-ru.json';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  settingsLocale,
  translateSettings,
  formatSettings,
  localizeSettingsState,
  type SettingsDisplayState,
} from '../plugin/src/search/settings-i18n';
import { defaultSettings } from '../plugin/src/search/settings';

test('UX-L10N-01: settings follow Obsidian language, not OS or stored plugin preferences', () => {
  for (const language of ['ru', 'ru-RU', 'RU_ru'])
    assert.equal(settingsLocale(language), 'ru', language);
  for (const language of ['en', 'en-US', 'de', 'uk', '', 'be'])
    assert.equal(settingsLocale(language), 'en', language);
  assert.equal(translateSettings('Settings view', 'ru'), 'Режим отображения настроек');
  assert.equal(translateSettings('Settings view', 'en'), 'Settings view');
  assert.equal(translateSettings('Settings view', 'de'), 'Settings view');
  assert.equal(translateSettings('Configure documents', 'ru-RU'), 'Настроить обработку документов');
  assert.equal(translateSettings('Cancel draft', 'ru'), 'Отменить изменения');
  assert.equal(
    translateSettings('Cloud HTTPS (unavailable)', 'ru'),
    'Облачный HTTPS (запросы недоступны)',
  );
  assert.equal(
    translateSettings('Embedding space change', 'ru'),
    'Изменение пространства эмбеддингов',
  );
  assert.equal(translateSettings('Close editor', 'ru'), 'Свернуть настройки');
  assert.equal(translateSettings('Refresh', 'en'), 'Refresh');
  assert.equal(
    translateSettings('Uses test data rather than a live ranking model.', 'ru'),
    'Используются тестовые данные вместо рабочей модели ранжирования.',
  );
  assert.equal(
    translateSettings('Uses test data rather than a live ranking model.', 'en'),
    'Uses test data rather than a live ranking model.',
  );
});

test('UX-L10N-02: status and validation messages translate without modifying raw diagnostics', () => {
  const values = {
    status: localizeSettingsState('ready', 'ru'),
    enabled: translateSettings('enabled', 'ru'),
    paused: translateSettings('not paused', 'ru'),
    error: 'SOURCE_NOT_READY',
  };
  const message = formatSettings(
    'Status: {status}; {enabled}; {paused}; error: {error}.',
    values,
    'ru',
  );
  assert.equal(message, 'Состояние: готов; включён; не приостановлен; ошибка: SOURCE_NOT_READY.');
  assert.equal(
    formatSettings(
      'Failed or cancelled: {error}. Offline search remains separate.',
      { error: 'PERMISSION_DENIED' },
      'ru',
    ),
    'Ошибка или отмена: PERMISSION_DENIED. Автономный поиск работает независимо.',
  );
  assert.equal(
    translateSettings('Enter an absolute trusted local path.', 'ru'),
    'Укажите абсолютный доверенный локальный путь.',
  );
  assert.equal(
    translateSettings('Could not save. Your unsaved draft is retained; retry or cancel.', 'ru'),
    'Не удалось сохранить. Введённые параметры остались в форме: повторите попытку или отмените изменения.',
  );
  assert.equal(translateSettings('constructor', 'ru'), 'constructor');
  assert.equal(translateSettings('__proto__', 'ru'), '__proto__');
});

test('UX-L10N-03: presentation language does not persist or mutate capability preferences', () => {
  const settings = defaultSettings();
  settings.ai.reranking = { state: 'disabled' };
  settings.presentationMode = 'expert';
  const before = structuredClone(settings);
  for (const language of ['ru', 'en', 'ru-RU', 'de']) {
    assert.ok(translateSettings('Provider state', language).length);
    assert.ok(formatSettings('OKS: cleared {count} derived files.', { count: 2 }, language).length);
    assert.deepEqual(settings, before);
  }
});

test('UX-L10N-04: all typed Settings states have Russian labels and preserve English fallback', () => {
  const expected = {
    initializing: 'инициализация',
    ready: 'готов',
    degraded: 'ограниченная работоспособность',
    failed: 'ошибка',
    unavailable: 'недоступен',
    disabled: 'отключён',
    none: 'нет',
    'local-stdio': 'локальный stdio',
    running: 'выполняется',
    partial: 'частично обработано',
    empty: 'нет содержимого',
    unsupported: 'не поддерживается',
    indexing: 'индексация',
    indexed: 'проиндексировано',
    searching: 'выполняется поиск',
    'not-ready': 'не готов',
    ok: 'успешно',
    lexical: 'лексический',
    dense: 'семантический',
    hybrid: 'гибридный',
  } satisfies Record<SettingsDisplayState, string>;
  for (const [state, ru] of Object.entries(expected)) {
    assert.equal(localizeSettingsState(state, 'ru'), ru, state);
    assert.equal(localizeSettingsState(state, 'ru-RU'), ru, state);
    assert.equal(localizeSettingsState(state, 'en'), state);
    assert.equal(localizeSettingsState(state, 'de'), state);
  }
  for (const code of [
    'SOURCE_STALE',
    'PERMISSION_DENIED',
    'ADVANCED_TIMEOUT',
    'RECONCILING',
    'INDEX_DURABILITY_UNCERTAIN',
    'constructor',
    '__proto__',
  ])
    assert.equal(localizeSettingsState(code, 'ru'), code);
  const navigation = translateSettings(
    'To prepare the semantic index, open Open Standalone search → Optional local API dense / hybrid search → Prepare explicit dense index rebuild. Select the Markdown files and vector length, then confirm. The index is not rebuilt automatically.',
    'ru',
  );
  for (const label of [
    'Open Standalone search',
    'Optional local API dense / hybrid search',
    'Prepare explicit dense index rebuild',
  ])
    assert.ok(navigation.includes(label));
});

test('CHECK-01: connection check labels and typed errors are localized without translating diagnostic codes', () => {
  assert.equal(translateSettings('Check', 'ru'), 'Проверить');
  assert.equal(translateSettings('Check', 'en'), 'Check');
  assert.equal(translateSettings('Checking connection…', 'ru'), 'Проверка выполняется…');
  const reason = translateSettings('Authentication failed. Check the bearer token.', 'ru');
  const message = formatSettings(
    'Check failed ({ms} ms): {reason} ({code})',
    { ms: 120, reason, code: 'UNAUTHENTICATED' },
    'ru',
  );
  assert.equal(
    message,
    'Ошибка проверки (120 мс): Ошибка авторизации. Проверьте bearer-токен. (UNAUTHENTICATED)',
  );
});

test('06B.2c graph settings distinguish saved mapping from verified readiness in RU/EN', () => {
  assert.equal(translateSettings('Local knowledge graph', 'ru'), 'Локальный граф знаний');
  assert.equal(translateSettings('Disable graph', 'ru'), 'Отключить граф');
  assert.equal(
    translateSettings('Graph mapping saved. Open graph search to use it.', 'ru'),
    'Правила построения графа сохранены. Для работы с ними откройте поиск по графу.',
  );
  assert.equal(translateSettings('Graph mapping (JSON)', 'de'), 'Graph mapping (JSON)');
});

test('Settings translations preserve placeholders and contain user-facing text', () => {
  const placeholders = (value: string) =>
    [...value.matchAll(/\{[a-zA-Z]+\}/g)].map((match) => match[0]).sort();
  for (const [source, translated] of Object.entries(catalog)) {
    assert.ok(source.trim() && translated.trim(), source);
    assert.deepEqual(placeholders(translated), placeholders(source), source);
    assert.equal(translateSettings(source, 'ru'), translated);
  }
});
