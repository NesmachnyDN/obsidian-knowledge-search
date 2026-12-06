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
  new Setting(section).setName(t('Local search')).setDesc(
    s
      ? f('Status: {status}; {enabled}; {paused}; error: {error}.', {
          status: st(s.status),
          enabled: t(s.enabled ? 'enabled' : 'disabled'),
          paused: t(s.paused ? 'paused' : 'not paused'),
          error: s.error ?? t('none'),
        })
      : t('Search status is not available yet. Use Refresh to check again.'),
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
          t('Confirm each request before sending note content.')
      : t('AI is off. Local search does not need an AI connection.'),
  );
  const settings = state.current();
  const health = state.health();
  const ingestion = state.ingestionStatus?.();
  new Setting(section).setName(t('Optional local capabilities')).setDesc(
    f(
      'Diagnostic service: {backend}; additional document processing: {ingestion}; manual test: {probe}. Diagnostic tools are in Expert view.',
      {
        backend: settings.advanced.enabled
          ? f('enabled; service status: {status}', { status: st(health.status) }) +
            (health.error ? ' (' + health.error + ')' : '')
          : t('disabled'),
        ingestion: settings.ingestion.enabled
          ? f('enabled; processing state: {status}', {
              status: st(ingestion?.status ?? 'unavailable'),
            })
          : t('disabled'),
        probe: settings.probe.fixtureMode ? t('enabled for manual use') : t('disabled'),
      },
    ),
  );
  section.createEl('p', {
    text: t(
      'Search notes immediately without internet, Python or an AI account. For attachments, use Documents below.',
    ),
  });
}

export function renderIndexStatus(root: HTMLElement, state: IndexStatusState): HTMLElement {
  const section = heading(root, 'Index & maintenance');
  const basic = state.searchStatus?.();
  new Setting(section).setName(t('Offline index')).setDesc(
    basic
      ? f(
          'Status: {status}; indexed sources: {sources}; records: {records}; busy: {busy}; warning: {warning}; error: {error}. Counts show indexed content only.',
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
      : t('Run a search to see its requested mode and actual result here.'),
  );
  const embedding = state.current().ai.embedding;
  const apiState =
    embedding.state === 'disabled'
      ? 'Provider disabled.'
      : embedding.state === 'invalid'
        ? 'Unavailable: invalid saved provider preferences.'
        : embedding.state === 'configured' && embedding.transport === 'cloud'
          ? 'Cloud requests are unavailable. Use a supported local HTTP connection.'
          : 'Local provider configured; check the connection before use.';
  new Setting(section)
    .setName(t('API dense index (selected Markdown corpus)'))
    .setDesc(
      t(apiState) +
        (embedding.state === 'configured' && embedding.transport === 'local'
          ? ' ' +
            t(
              'To prepare the semantic index, open Open Standalone search → Optional local API dense / hybrid search → Prepare explicit dense index rebuild. Select the Markdown files and vector length, then confirm. The index is not rebuilt automatically.',
            )
          : ''),
    );
  return section;
}

export function renderLegacyIndexStatus(section: HTMLElement, state: IndexStatusState): void {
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
      : t('Separate BGE-M3 index unavailable. Enable additional document processing to use it.'),
  );
}
