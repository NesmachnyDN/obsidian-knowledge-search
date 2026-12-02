/** Read-only settings status presentation. No operation or settings ownership. */
import { Setting } from 'obsidian';
import { t, f, st, heading } from './settings-layout';
import type { SearchSettings } from './settings';
import type { SearchStatus } from './status';
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { RetrievalStatus } from '../advanced/retrieval-manager';
import type { SearchResponse } from '../standalone/contracts';
export type BasicResponse = Pick<SearchResponse, 'requestedMode' | 'executedMode' | 'status'>;
type OverviewState = {
  current: () => SearchSettings;
  searchStatus?: () => SearchStatus | undefined;
  health: () => AdvancedHealth;
  ingestionStatus?: () => IngestionStatus | undefined;
};
type IndexStatusState = Pick<OverviewState, 'current' | 'searchStatus'> & {
  lastBasic?: () => BasicResponse | undefined;
  retrievalStatus?: () => RetrievalStatus | undefined;
};
export function renderOverview(root: HTMLElement, state: OverviewState): void {
  const section = heading(root, 'Overview');
  const s = state.searchStatus?.();
  new Setting(section).setName(t('Offline Markdown search')).setDesc(
    s
      ? f('Status: {status}; {enabled}; {paused}; error: {error}.', {
          status: st(s.status),
          enabled: t(s.enabled ? 'enabled' : 'disabled'),
          paused: t(s.paused ? 'paused' : 'not paused'),
          error: s.error ?? t('none'),
        })
      : t('State not yet available. No AI service is required.'),
  );
  const roles = state.current().ai;
  const active = (Object.keys(roles) as (keyof typeof roles)[]).filter(
    (role) => roles[role].state !== 'disabled',
  );
  new Setting(section).setName(t('Optional AI capabilities')).setDesc(
    active.length
      ? active
          .map((role) =>
            f('{role}: {status}', {
              role: t(role),
              status: t(
                roles[role].state === 'configured'
                  ? 'configured, not verified'
                  : 'invalid / unavailable',
              ),
            }),
          )
          .join('; ') +
          '. ' +
          t('Configuration is not execution authorization.')
      : t('All optional AI roles are disabled. Basic search works without an API.'),
  );
  const settings = state.current();
  const health = state.health();
  const ingestion = state.ingestionStatus?.();
  new Setting(section).setName(t('Optional local capabilities')).setDesc(
    f(
      'Health-only backend: {backend}; document ingestion: {ingestion}; legacy synthetic probe: {probe}. Health and processing state do not imply AI readiness. Backend and probe setup: Expert.',
      {
        backend: settings.advanced.enabled
          ? f('enabled; transport state: {status}', { status: st(health.status) }) +
            (health.error ? ' (' + health.error + ')' : '')
          : t('disabled'),
        ingestion: settings.ingestion.enabled
          ? f('enabled; processing state: {status}', {
              status: st(ingestion?.status ?? 'unavailable'),
            })
          : t('disabled'),
        probe: settings.probe.fixtureMode
          ? t('enabled for manual use; not a running-state indicator')
          : t('disabled'),
      },
    ),
  );
  section.createEl('p', {
    text: t(
      'Basic search works offline with no Python, API key, model or download. Other formats and AI operations require their own independently accepted capability.',
    ),
  });
}

export function renderIndexStatus(root: HTMLElement, state: IndexStatusState): HTMLElement {
  const section = heading(root, 'Index & maintenance');
  const basic = state.searchStatus?.();
  new Setting(section).setName(t('Offline index')).setDesc(
    basic
      ? f(
          'Status: {status}; indexed sources: {sources}; records: {records}; busy: {busy}; warning: {warning}; error: {error}. Counts are not an estimate of total Vault coverage.',
          {
            status: st(basic.status),
            sources: basic.sources,
            records: basic.records,
            busy: t(basic.busy ? 'yes' : 'no'),
            warning: basic.maintenanceWarning ?? t('none'),
            error: basic.error ?? t('none'),
          },
        )
      : t('Index state not available.'),
  );
  const last = state.lastBasic?.();
  new Setting(section).setName(t('Last verified basic search')).setDesc(
    last
      ? f('Requested: {requested}; executed: {executed}; result: {result}.', {
          requested: st(last.requestedMode),
          executed: st(last.executedMode),
          result: st(last.status),
        })
      : t('No current search response. Requested and executed modes appear in search results.'),
  );
  const embedding = state.current().ai.embedding;
  const apiState =
    embedding.state === 'disabled'
      ? 'Provider disabled.'
      : embedding.state === 'invalid'
        ? 'Unavailable: invalid saved provider preferences.'
        : embedding.state === 'configured' && embedding.transport === 'cloud'
          ? 'Unavailable: cloud execution is not supported by the current local API pilot.'
          : 'Local provider configured; not verified by preferences.';
  new Setting(section)
    .setName(t('API dense index (selected Markdown corpus)'))
    .setDesc(
      t(apiState) +
        ' ' +
        t(
          'Index readiness and coverage are not verified in Settings. Use Open Standalone search → Optional local API dense / hybrid search → Prepare explicit dense index rebuild. Select exact corpus paths and vector dimension, then authorize the operation. No automatic rebuild.',
        ),
    );
  const retrieval = state.retrievalStatus?.();
  new Setting(section).setName(t('Legacy local BGE-M3 index (documents)')).setDesc(
    retrieval
      ? f(
          'State: {status}; lexical: {lexical}; dense: {dense}; indexed sources: {sources}; chunks: {chunks}; error: {error}. This is not the API dense index.',
          {
            status: st(retrieval.status),
            lexical: st(retrieval.lexical),
            dense: st(retrieval.dense),
            sources: retrieval.indexedSources,
            chunks: retrieval.indexedChunks,
            error: retrieval.error ?? t('none'),
          },
        )
      : t('Unavailable / not verified. This is not the API dense index.'),
  );
  return section;
}
