/** Presentation-only settings translations. English is the canonical fallback.
 * Keep identifiers, persisted values and raw diagnostic codes untranslated.
 */
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { RetrievalStatus } from '../advanced/retrieval-manager';
import type { SearchResponse } from '../standalone/contracts';
import type { EngineState } from '../standalone/engine';

// Every runtime state rendered by Settings must have a catalog entry.
// Protocol identifiers and diagnostic codes are not display states.
export type SettingsDisplayState =
  | EngineState['status']
  | AdvancedHealth['status']
  | AdvancedHealth['profile']
  | IngestionStatus['status']
  | RetrievalStatus['status']
  | RetrievalStatus['lexical']
  | RetrievalStatus['dense']
  | SearchResponse['status']
  | SearchResponse['requestedMode']
  | SearchResponse['executedMode'];

export type SettingsLocale = 'en' | 'ru';

export function settingsLocale(language: string): SettingsLocale {
  return /^ru(?:-|$)/i.test(language.trim().replace(/_/g, '-')) ? 'ru' : 'en';
}

import ruCatalog from './settings-ru.json';

const russian: Readonly<Record<string, string>> = ruCatalog satisfies Record<
  SettingsDisplayState,
  string
>;

export function translateSettings(source: string, language: string): string {
  return settingsLocale(language) === 'ru' && Object.hasOwn(russian, source)
    ? russian[source]!
    : source;
}

export function formatSettings(
  source: string,
  values: Record<string, string | number>,
  language: string,
): string {
  return translateSettings(source, language).replace(/\{([a-zA-Z]+)\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : match,
  );
}

export function localizeSettingsState(state: string | undefined, language: string): string {
  return translateSettings(state ?? 'none', language);
}
