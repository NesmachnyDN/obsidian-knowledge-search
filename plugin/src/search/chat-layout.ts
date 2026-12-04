import type { ScopeSelector } from '../standalone/chat-scope';
import {
  CHAT_STYLE,
  scopeDetails,
  propertyTypeDescription,
  type Translate,
} from './chat-presentation';
import { textElement } from './render';

export interface ChatControls {
  add<K extends keyof HTMLElementTagNameMap>(
    parent: HTMLElement,
    tag: K,
    text?: string,
    cls?: string,
  ): HTMLElementTagNameMap[K];
  button(
    parent: HTMLElement,
    text: string,
    action: () => void,
    guard?: () => boolean,
  ): HTMLButtonElement;
  select(
    parent: HTMLElement,
    label: string,
    options: readonly (readonly [string, string])[],
  ): HTMLSelectElement;
  input(parent: HTMLElement, label: string, type?: string): HTMLInputElement;
  field(parent: HTMLElement, label: string): HTMLElement;
}

export class ChatDom implements ChatControls {
  constructor(private readonly current: (node: Node) => boolean) {}
  add<K extends keyof HTMLElementTagNameMap>(
    parent: HTMLElement,
    tag: K,
    text = '',
    cls?: string,
  ): HTMLElementTagNameMap[K] {
    const el = textElement(parent.ownerDocument, tag, text, cls);
    parent.appendChild(el);
    return el;
  }
  button(
    parent: HTMLElement,
    text: string,
    action: () => void,
    guard?: () => boolean,
  ): HTMLButtonElement {
    const el = this.add(parent, 'button', text);
    el.onclick = () => {
      if (this.current(el) && (!guard || guard())) action();
    };
    return el;
  }
  select(
    parent: HTMLElement,
    label: string,
    options: readonly (readonly [string, string])[],
  ): HTMLSelectElement {
    const select = this.add(parent, 'select');
    select.setAttribute('aria-label', label);
    for (const [value, text] of options) {
      const option = this.add(select, 'option', text);
      option.value = value;
    }
    return select;
  }
  input(parent: HTMLElement, label: string, type = 'text'): HTMLInputElement {
    const input = this.add(parent, 'input');
    input.type = type;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    return input;
  }
  field(parent: HTMLElement, label: string): HTMLElement {
    return this.add(parent, 'label', label, 'oks-chat-field');
  }
  detail(parent: HTMLElement, label: string, value: string | number): void {
    this.add(parent, 'p', label + value);
  }
}

export type ScopeFormValues = [string, string, string, string, string, string, string];

export function buildScopeForm(
  panel: HTMLDetailsElement,
  ui: ChatControls,
  t: Translate,
  current: (node: Node) => boolean,
  updateScope: () => void,
  apply: (values: ScopeFormValues) => void,
) {
  const scopeControls = ui.add(panel, 'section', '', 'oks-chat-scope-form');
  const kind = ui.select(
    ui.field(scopeControls, t('Search in', 'Искать в')),
    t('Scope', 'Область'),
    [
      ['', t('Choose scope', 'Выберите область')],
      ['vault-wide', t('Entire vault', 'Вся база знаний')],
      ['files', t('Specific files', 'Выбранные файлы')],
      ['folder', t('Folder', 'Папка')],
      ['properties', t('Metadata filters', 'Фильтры метаданных')],
      ['applied-results', t('Current search results', 'Текущие результаты поиска')],
    ],
  );
  const valueField = ui.field(scopeControls, '');
  const valueLabel = ui.add(valueField, 'span');
  const value = ui.add(valueField, 'textarea');
  value.rows = 2;
  value.setAttribute('aria-label', t('Scope path or property', 'Путь или свойство'));
  const metadata = ui.add(scopeControls, 'div', '', 'oks-chat-fields');
  const type = ui.select(
    ui.field(metadata, t('Property type', 'Тип свойства')),
    t('Property type', 'Тип свойства'),
    ['string', 'number', 'boolean', 'date', 'null', 'list'].map(
      (value) => [value, propertyTypeDescription(value, t)] as const,
    ),
  );
  const op = ui.select(
    ui.field(metadata, t('Condition', 'Условие')),
    t('Property operation', 'Условие'),
    [
      ['eq', t('Equals', 'Равно')],
      ['contains', t('Contains', 'Содержит')],
    ],
  );
  const propertyValue = ui.input(
    ui.field(metadata, t('Value', 'Значение')),
    t('Property value', 'Значение свойства'),
  );
  const tag = ui.input(ui.field(metadata, t('Tag', 'Тег')), t('Tag', 'Тег'));
  const link = ui.input(
    ui.field(metadata, t('Link target', 'Связанная заметка')),
    t('Link target', 'Цель ссылки'),
  );
  const hint = ui.add(scopeControls, 'p', '', 'oks-chat-hint');
  const syncFields = () => {
    const k = kind.value;
    valueField.hidden = !['files', 'folder', 'properties'].includes(k);
    metadata.hidden = k !== 'properties';
    valueLabel.textContent =
      k === 'files'
        ? t('File paths (one per line)', 'Пути файлов (по одному на строку)')
        : k === 'folder'
          ? t('Folder path', 'Путь к папке')
          : t('Property name (optional)', 'Имя свойства (необязательно)');
    value.placeholder =
      k === 'files'
        ? t('Folder/note.md', 'Папка/заметка.md')
        : k === 'folder'
          ? t('Folder/Subfolder', 'Папка/Подпапка')
          : t('project', 'project');
    hint.textContent =
      k === 'vault-wide'
        ? t(
            'Search all eligible indexed sources. Exclusions remain in effect.',
            'Поиск по всем доступным источникам индекса с учётом исключений.',
          )
        : k === 'applied-results'
          ? t(
              'Use the files from the current search results.',
              'Использовать файлы из текущих результатов поиска.',
            )
          : k === 'properties'
            ? t(
                'Enter a property, tag or linked note.',
                'Укажите свойство, тег или связанную заметку.',
              )
            : k === ''
              ? t(
                  'Choose where to search. You can also use the OKS commands in an open note.',
                  'Выберите, где искать. Для открытой заметки доступны команды OKS.',
                )
              : t(
                  'Use paths relative to the vault.',
                  'Укажите пути относительно корня базы знаний.',
                );
  };
  const clearScopeFields = () => {
    value.value = '';
    type.value = 'string';
    op.value = 'eq';
    propertyValue.value = '';
    tag.value = '';
    link.value = '';
  };
  syncFields();

  kind.oninput = () => {
    if (current(kind)) {
      clearScopeFields();
      syncFields();
      updateScope();
    }
  };
  for (const input of [value, type, op, propertyValue, tag, link])
    input.oninput = () => {
      if (current(input)) updateScope();
    };
  const scopeActions = ui.add(scopeControls, 'div', '', 'oks-chat-actions');
  ui.button(scopeActions, t('Apply scope', 'Применить область'), () =>
    apply([
      kind.value,
      value.value,
      type.value,
      op.value,
      propertyValue.value,
      tag.value,
      link.value,
    ]),
  ).addClass('oks-chat-primary');
  return {
    reset: () => {
      kind.value = '';
      clearScopeFields();
      syncFields();
    },
    focus: () => kind.focus(),
  };
}

export function buildComposer(
  layout: HTMLElement,
  ui: ChatControls,
  t: Translate,
  defaultTopK: number,
  current: (node: Node) => boolean,
  changed: () => void,
  submit: () => void,
  cancelled: () => void,
) {
  const composer = ui.add(layout, 'section', '', 'oks-chat-composer');
  const question = ui.add(composer, 'textarea', '', 'oks-chat-question');
  question.placeholder = t(
    'Ask a question or enter keywords…',
    'Задайте вопрос или введите ключевые слова…',
  );
  question.setAttribute('aria-label', t('Question', 'Вопрос'));
  const options = ui.add(composer, 'details', '', 'oks-chat-options');
  ui.add(options, 'summary', t('Search options', 'Параметры поиска'));
  const optionFields = ui.add(options, 'div', '', 'oks-chat-fields');
  const topK = ui.input(
    ui.field(optionFields, t('Maximum excerpts (1–50)', 'Максимум фрагментов (1–50)')),
    t('Maximum excerpts', 'Максимум фрагментов'),
    'number',
  );
  topK.min = '1';
  topK.max = '50';
  topK.value = String(defaultTopK);
  const match = ui.select(
    ui.field(optionFields, t('Match mode', 'Режим поиска')),
    t('Match mode', 'Режим поиска'),
    [
      ['terms', t('By keywords', 'По ключевым словам')],
      ['literal', t('Exact phrase', 'Точная фраза')],
    ],
  );
  for (const input of [question, topK, match])
    input.oninput = () => {
      if (current(input)) {
        changed();
      }
    };
  const message = ui.add(composer, 'p', '', 'oks-chat-status');
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  const actions = ui.add(composer, 'div', '', 'oks-chat-actions');
  const send = ui.button(actions, t('Find sources', 'Найти источники'), submit);
  send.addClass('oks-chat-primary');
  const cancel = ui.button(actions, t('Cancel', 'Отменить'), () => {
    cancelled();
    question.focus();
  });
  cancel.hidden = true;
  ui.add(
    actions,
    'span',
    t('Enter — search · Shift+Enter — new line', 'Enter — поиск · Shift+Enter — новая строка'),
    'oks-chat-hint',
  );
  question.onkeydown = (event) => {
    if (!current(event.currentTarget as Node)) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!send.disabled) submit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelled();
    }
  };
  return { question, topK, match, message, send, cancel };
}

export function renderScopeDetails(
  info: HTMLElement,
  selector: ScopeSelector,
  ui: ChatControls,
  t: Translate,
): void {
  info.replaceChildren();
  const identities = scopeDetails(selector);
  if (!identities.length) return;
  const details = ui.add(info, 'details');
  ui.add(details, 'summary', t('Selected source paths', 'Пути выбранных источников'));
  const list = ui.add(details, 'ul', '', 'oks-chat-scope-details');
  for (const identity of identities) ui.add(list, 'li', identity);
}

export function buildChatHeader(
  root: HTMLElement,
  ui: ChatControls,
  t: Translate,
  title: string,
  newChat: () => void,
  settings: () => void,
): HTMLElement {
  root.replaceChildren();
  root.addClass('oks-search');
  root.addClass('oks-chat');
  ui.add(root, 'style', CHAT_STYLE);
  const layout = ui.add(root, 'div', '', 'oks-chat-layout');
  const header = ui.add(layout, 'header', '', 'oks-chat-header');
  ui.add(header, 'h2', title);
  const headerActions = ui.add(header, 'div', '', 'oks-chat-actions');
  ui.button(headerActions, t('New chat', 'Новый чат'), newChat);
  ui.button(headerActions, t('Settings', 'Настройки'), settings);
  return layout;
}

export function buildChatScopePanel(layout: HTMLElement, ui: ChatControls, t: Translate) {
  const panel = ui.add(layout, 'details', '', 'oks-chat-panel');
  panel.open = true;
  const label = ui.add(panel, 'summary', t('No scope selected', 'Область поиска не выбрана'));
  const info = ui.add(layout, 'section', '', 'oks-chat-scope-info');
  return { panel, label, info };
}

export function buildChatStream(layout: HTMLElement, ui: ChatControls, t: Translate) {
  const stream = ui.add(layout, 'section', '', 'oks-chat-stream');
  const empty = ui.add(stream, 'div', '', 'oks-chat-empty');
  ui.add(empty, 'h3', t('Ask your knowledge base', 'Задайте вопрос базе знаний'));
  ui.add(
    empty,
    'p',
    t(
      'Choose sources and find relevant excerpts.',
      'Выберите область поиска и найдите нужные фрагменты документов.',
    ),
  );
  const transcript = ui.add(stream, 'section', '', 'oks-chat-history');
  const work = ui.add(stream, 'section', '', 'oks-chat-work');
  const coverage = ui.add(layout, 'p', '', 'oks-chat-coverage');
  return { empty, transcript, work, coverage };
}
