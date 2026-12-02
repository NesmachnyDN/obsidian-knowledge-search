import { getLanguage, Notice, type Plugin } from 'obsidian';
import { IngestError } from '../advanced/protocol';
import { StandaloneError } from '../standalone/contracts';
import { settingsLocale } from './settings-i18n';

type CoreActions = {
  openChat: (kind?: 'active-note' | 'editor-selection') => Promise<void>;
  openFirstSource: () => unknown;
  openBaselinePreview: () => Promise<void>;
  controlSearch: (action: 'pause' | 'resume' | 'cancel' | 'rebuild') => Promise<void>;
};

/** Register host controls only; their effects remain owned by the composition root. */
export function registerCoreCommands(
  host: Pick<Plugin, 'addCommand' | 'addRibbonIcon'>,
  actions: CoreActions,
): void {
  const chatLabel = (en: string, ru: string) => (settingsLocale(getLanguage()) === 'ru' ? ru : en);
  const chat = (kind?: 'active-note' | 'editor-selection') => {
    void actions
      .openChat(kind)
      .catch(
        (error) =>
          new Notice('OKS Chat: ' + (error instanceof StandaloneError ? error.code : 'NOT_READY')),
      );
  };
  host.addRibbonIcon('messages-square', chatLabel('Open OKS chat', 'Открыть чат OKS'), () =>
    chat(),
  );
  host.addCommand({
    id: 'open-chat',
    name: chatLabel('Open OKS chat', 'Открыть чат OKS'),
    callback: () => chat(),
  });
  host.addCommand({
    id: 'open-chat-active-note',
    name: chatLabel('Chat with active note', 'Чат по активной заметке'),
    callback: () => chat('active-note'),
  });
  host.addCommand({
    id: 'open-chat-editor-selection',
    name: chatLabel('Chat with editor selection', 'Чат по выделенному фрагменту'),
    callback: () => chat('editor-selection'),
  });
  host.addCommand({
    id: 'open-first-search-source',
    name: 'Verify and open first search source',
    callback: () => {
      void actions.openFirstSource();
    },
  });
  host.addCommand({
    id: 'confirm-initial-lifecycle-baseline',
    name: chatLabel(
      'Preview initial existing-material baseline',
      'Просмотреть исходный набор существующих материалов',
    ),
    callback: () => {
      void actions.openBaselinePreview();
    },
  });
  for (const action of ['pause', 'resume', 'cancel', 'rebuild'] as const)
    host.addCommand({
      id: `${action}-standalone`,
      name: `${action[0]!.toUpperCase() + action.slice(1)} Standalone indexing`,
      callback: () => {
        void actions.controlSearch(action);
      },
    });
}

type AdvancedActions = {
  ingest: () => Promise<void>;
  index: (rebuild: boolean) => Promise<void>;
  openSearch: () => void;
  cancel: () => Promise<void>;
  runProbe: () => Promise<void>;
  cancelProbe: () => void;
};

export function registerAdvancedCommands(
  host: Pick<Plugin, 'addCommand'>,
  actions: AdvancedActions,
): void {
  host.addCommand({
    id: 'ingest-active-advanced-source',
    name: 'Ingest active Vault document (Advanced opt-in)',
    callback: () => {
      void actions
        .ingest()
        .catch(
          (error) =>
            new Notice(
              'OKS Advanced: ' +
                (error instanceof IngestError ? error.code : 'ADVANCED_UNAVAILABLE'),
            ),
        );
    },
  });
  for (const [id, name, rebuild] of [
    [
      'index-active-advanced-source',
      'Build BGE-M3 index for active Vault document (Advanced)',
      false,
    ],
    [
      'rebuild-active-advanced-source',
      'Rebuild model index for active Vault document (Advanced)',
      true,
    ],
  ] as const)
    host.addCommand({
      id,
      name,
      callback: () => {
        void actions
          .index(rebuild)
          .catch(
            (error) =>
              new Notice(
                'OKS Advanced: ' + (error instanceof Error ? error.message : 'INDEX_FAILED'),
              ),
          );
      },
    });
  host.addCommand({
    id: 'open-advanced-search',
    name: 'Open Advanced lexical/dense/hybrid search',
    callback: () => {
      actions.openSearch();
    },
  });
  host.addCommand({
    id: 'cancel-advanced-work',
    name: 'Cancel Advanced indexing / retrieval',
    callback: () => {
      void actions.cancel().catch(() => new Notice('OKS Advanced: cancel failed'));
    },
  });
  host.addCommand({
    id: 'run-synthetic-evidence-probe',
    name: 'Run synthetic evidence probe',
    callback: () => {
      void actions.runProbe();
    },
  });
  host.addCommand({
    id: 'cancel-synthetic-evidence-probe',
    name: 'Cancel synthetic evidence probe',
    callback: () => actions.cancelProbe(),
  });
}
