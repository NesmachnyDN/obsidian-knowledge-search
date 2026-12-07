import { getLanguage, Notice } from 'obsidian';
import { settingsLocale } from './settings-i18n';
import { SearchView, SEARCH_VIEW } from './view';
import { ChatView, CHAT_VIEW } from './chat-view';
import type { HostPresentation } from './host-presentation';
import type { SearchController } from './controller';
import type { SearchSettings } from './settings';
import type { DenseUiController } from '../ai/dense-ui-controller';
import type { DenseMachine } from '../ai/dense-machine';

type ViewPort = Readonly<{
  controller(): SearchController;
  settings(): SearchSettings;
  control(action: 'pause' | 'cancel' | 'resume' | 'rebuild'): Promise<void>;
  denseUi(): DenseUiController;
  denseMachine(): DenseMachine;
  openSearch(): Promise<void>;
  openChatSettings(): void;
}>;

/** Register the two existing views through the single host presentation owner. */
export function registerSearchViews(presentation: HostPresentation, port: ViewPort): void {
  presentation.registerViews(
    {
      type: SEARCH_VIEW,
      factory: (leaf) =>
        new SearchView(
          leaf,
          port.controller(),
          () => port.settings(),
          (action) => port.control(action),
          port.denseUi(),
          port.denseMachine(),
        ),
    },
    {
      type: CHAT_VIEW,
      factory: (leaf) =>
        new ChatView(
          leaf,
          port.controller(),
          () => port.settings(),
          () => port.openChatSettings(),
        ),
    },
    () =>
      port.openSearch().catch(() => {
        new Notice('OKS Search: NOT_READY');
      }),
    settingsLocale(getLanguage()) === 'ru' ? 'Открыть поиск OKS' : 'Open OKS search',
  );
}
