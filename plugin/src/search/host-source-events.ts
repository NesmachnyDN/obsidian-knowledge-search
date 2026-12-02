import type { Plugin, TAbstractFile } from 'obsidian';

type SourceEvent = 'create' | 'modify' | 'delete' | 'rename' | 'metadata';
type Change = (
  file: TAbstractFile,
  oldPath?: string,
  fixtureChange?: boolean,
  event?: SourceEvent,
) => void;

/** Translate native events without admitting a lifecycle operation.
 * Registration order and probe-invalidating event categories are intentional.
 */
export function registerNativeSourceEvents(
  host: Pick<Plugin, 'app' | 'registerEvent'>,
  change: Change,
): void {
  host.registerEvent(
    host.app.vault.on('create', (file) => change(file, undefined, false, 'create')),
  );
  host.registerEvent(
    host.app.vault.on('modify', (file) => change(file, undefined, true, 'modify')),
  );
  host.registerEvent(
    host.app.vault.on('delete', (file) => change(file, undefined, true, 'delete')),
  );
  host.registerEvent(
    host.app.vault.on('rename', (file, oldPath) => change(file, oldPath, true, 'rename')),
  );
  host.registerEvent(host.app.metadataCache.on('changed', (file) => change(file)));
}

type NativeSourceOwners = {
  navigator?: { invalidate(): void };
  engine?: { changed(path: string): void };
  dense?: { invalidateSources(paths: readonly string[]): void };
  ingestion: { invalidate(path: string): void };
  retrieval: { invalidate(path: string): void };
};

/** Capture the existing retirement obligations, not a second authority.
 * The composition root supplies already pinned owners; the controller owns
 * execution, ordering on failure, and retirement settlement.
 */
export function nativeSourceObligations(
  paths: readonly string[],
  owners: NativeSourceOwners,
): (() => void)[] {
  const { navigator, engine, dense, ingestion, retrieval } = owners;
  return [
    () => navigator?.invalidate(),
    ...paths.map((path) => () => engine?.changed(path)),
    () => dense?.invalidateSources(paths),
    ...paths.flatMap((path) => [
      () => ingestion.invalidate(path),
      () => retrieval.invalidate(path),
    ]),
  ];
}
