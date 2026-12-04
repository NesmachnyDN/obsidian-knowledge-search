import { resolve } from 'node:path';
import type { App, FileSystemAdapter, TFile, MarkdownView } from 'obsidian';
import type { AdvancedIngestionManager } from '../advanced/manager';
import type { AdvancedRetrievalManager } from '../advanced/retrieval-manager';
import { ModelError } from '../advanced/model-protocol';
import { IngestError, type IngestResponse } from '../advanced/protocol';
import type { RetrievalRequest, RetrievalResponse } from '../advanced/retrieval';
import type { SearchSettings } from './settings';

/** Legacy workers cannot yet prove the native hard scope for every physical read. */
export function legacySourceRouteAdmitted(): boolean {
  return false;
}

export type LegacyAdvancedPort = Readonly<{
  app(): App;
  isAdapter(value: unknown): value is FileSystemAdapter;
  isFile(value: unknown): value is TFile;
  isMarkdownView(value: unknown): value is MarkdownView;
  layoutReady(): boolean;
  settings(): SearchSettings;
  pluginId(): string;
  captureSourceCurrent(): () => boolean;
  storageBarriers: ReadonlyMap<string, Promise<void>>;
  ingestion: Pick<AdvancedIngestionManager, 'ingest' | 'recover' | 'verified'>;
  retrieval: Pick<AdvancedRetrievalManager, 'index' | 'search' | 'verifyHit'>;
  verified(path: string): Promise<IngestResponse | null>;
  ingest(path: string): Promise<IngestResponse>;
}>;

function admitLegacyDocument(
  path: string,
  readHost: () => LegacyAdvancedPort,
  kind: 'ingest' | 'index',
): {
  host: LegacyAdvancedPort;
  adapter: FileSystemAdapter;
  file: TFile;
  root: string;
  sourceCurrent: () => boolean;
} {
  if (!legacySourceRouteAdmitted())
    throw kind === 'ingest'
      ? new IngestError('ADVANCED_UNAVAILABLE')
      : new ModelError('MODEL_UNAVAILABLE');
  const host = readHost();
  const sourceCurrent = host.captureSourceCurrent();
  const adapter = host.app().vault.adapter;
  const file = host.app().vault.getAbstractFileByPath(path);
  if (
    !sourceCurrent() ||
    !host.layoutReady() ||
    !host.settings().ingestion.enabled ||
    !host.isAdapter(adapter) ||
    !host.isFile(file) ||
    file.path !== path
  )
    throw kind === 'ingest'
      ? new IngestError('SOURCE_REJECTED')
      : new ModelError('SOURCE_REJECTED');
  return { host, adapter, file, root: resolve(adapter.getBasePath()), sourceCurrent };
}
export async function ingestLegacyAdvanced(
  path: string,
  readHost: () => LegacyAdvancedPort,
): Promise<IngestResponse> {
  const { host, adapter, file, root, sourceCurrent } = admitLegacyDocument(
    path,
    readHost,
    'ingest',
  );
  try {
    await host.storageBarriers.get(root);
  } catch {
    throw new IngestError('ADVANCED_UNAVAILABLE');
  }
  const cfg = { ...host.settings().ingestion };
  const allowed = (): boolean =>
    sourceCurrent() &&
    host.layoutReady() &&
    host.settings().ingestion.enabled &&
    JSON.stringify(host.settings().ingestion) === JSON.stringify(cfg) &&
    host.app().vault.adapter === adapter &&
    host.app().vault.getAbstractFileByPath(path) === file &&
    file.path === path;
  if (!allowed()) throw new IngestError('ADVANCED_CANCELLED');
  const result = await host.ingestion.ingest(cfg, root, host.pluginId(), path, allowed);
  if (!allowed()) throw new IngestError('ADVANCED_CANCELLED');
  return result;
}

export async function verifiedLegacyAdvanced(
  path: string,
  readHost: () => LegacyAdvancedPort,
): Promise<IngestResponse | null> {
  if (!legacySourceRouteAdmitted()) return null;
  const host = readHost();
  const sourceCurrent = host.captureSourceCurrent();
  const file = host.app().vault.getAbstractFileByPath(path);
  if (!host.settings().ingestion.enabled || !sourceCurrent() || !host.isFile(file)) return null;
  const adapter = host.app().vault.adapter;
  if (!host.isAdapter(adapter)) return null;
  try {
    await host.storageBarriers.get(resolve(adapter.getBasePath()));
  } catch {
    throw new IngestError('ADVANCED_UNAVAILABLE');
  }
  if (
    !sourceCurrent() ||
    !host.settings().ingestion.enabled ||
    host.app().vault.adapter !== adapter ||
    host.app().vault.getAbstractFileByPath(path) !== file
  )
    return null;
  await host.ingestion.recover(resolve(adapter.getBasePath()), host.pluginId());
  const allowed = () =>
    sourceCurrent() &&
    host.settings().ingestion.enabled &&
    host.app().vault.adapter === adapter &&
    host.app().vault.getAbstractFileByPath(path) === file &&
    file.path === path;
  const result = await host.ingestion.verified(path, allowed);
  return allowed() ? result : null;
}

export async function indexLegacyAdvanced(
  path: string,
  rebuild: boolean,
  readHost: () => LegacyAdvancedPort,
): Promise<void> {
  const { host, adapter, file, root, sourceCurrent } = admitLegacyDocument(path, readHost, 'index');
  try {
    await host.storageBarriers.get(root);
  } catch {
    throw new ModelError('MODEL_UNAVAILABLE');
  }
  if (
    !sourceCurrent() ||
    !host.settings().ingestion.enabled ||
    host.app().vault.adapter !== adapter ||
    host.app().vault.getAbstractFileByPath(path) !== file
  )
    throw new ModelError('SOURCE_STALE');
  const cfg = { ...host.settings().ingestion };
  const authorized = () =>
    sourceCurrent() &&
    host.layoutReady() &&
    host.settings().ingestion.enabled &&
    JSON.stringify(host.settings().ingestion) === JSON.stringify(cfg) &&
    host.app().vault.getAbstractFileByPath(path) === file &&
    file.path === path;
  const verified = await host.verified(path);
  if (!authorized()) throw new ModelError('SOURCE_STALE');
  if (!verified) await host.ingest(path);
  if (!authorized()) throw new ModelError('SOURCE_STALE');
  await host.retrieval.index(cfg, root, host.pluginId(), path, authorized, rebuild);
  if (!authorized()) throw new ModelError('MODEL_CANCELLED');
}

export async function searchLegacyAdvanced(
  request: RetrievalRequest,
  readHost: () => LegacyAdvancedPort,
): Promise<RetrievalResponse> {
  if (!legacySourceRouteAdmitted()) throw new ModelError('MODEL_UNAVAILABLE');
  const host = readHost();
  const sourceCurrent = host.captureSourceCurrent();
  const adapter = host.app().vault.adapter;
  if (
    !sourceCurrent() ||
    !host.layoutReady() ||
    !host.settings().ingestion.enabled ||
    !host.isAdapter(adapter)
  )
    throw new ModelError('MODEL_UNAVAILABLE');
  const root = resolve(adapter.getBasePath());
  try {
    await host.storageBarriers.get(root);
  } catch {
    throw new ModelError('MODEL_UNAVAILABLE');
  }
  if (
    !sourceCurrent() ||
    !host.settings().ingestion.enabled ||
    host.app().vault.adapter !== adapter
  )
    throw new ModelError('MODEL_UNAVAILABLE');
  const cfg = { ...host.settings().ingestion };
  const authorized = (path: string): boolean =>
    host.layoutReady() &&
    sourceCurrent() &&
    host.settings().ingestion.enabled &&
    JSON.stringify(host.settings().ingestion) === JSON.stringify(cfg) &&
    host.isFile(host.app().vault.getAbstractFileByPath(path));
  const result = await host.retrieval.search(
    cfg,
    root,
    host.pluginId(),
    request,
    authorized,
    sourceCurrent,
  );
  if (!sourceCurrent() && result.status !== 'failed') throw new ModelError('MODEL_CANCELLED');
  return result;
}
