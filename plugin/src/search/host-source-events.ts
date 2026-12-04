import type { Plugin, TAbstractFile } from 'obsidian';
import type { NewMaterialTracker } from '../ai/new-material-tracker';
import { FIXTURE_PATH } from '../protocol';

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

type NativeChangePort<T extends { path: string }> = Readonly<{
  unloaded(): boolean;
  retireLifecycle(): void;
  effectivePolicySelected(): boolean;
  layoutReady(): boolean;
  isFile(value: unknown): value is T;
  fileAt(path: string): unknown;
  tracker: Pick<NewMaterialTracker<T>, 'created' | 'renamed' | 'changed' | 'invalidate'>;
  owners(): NativeSourceOwners;
  probeOwners(): Readonly<{ probe?: { cancel(): void }; modal?: { close(): void } }>;
  invalidateSource(obligations: readonly (() => void)[]): void;
  invalidatePreview(): void;
}>;

function updateLegacyMarking<T extends { path: string }>(
  file: { path: string },
  oldPath: string | undefined,
  event: SourceEvent,
  paths: readonly string[],
  host: NativeChangePort<T>,
): void {
  if (
    !host.effectivePolicySelected() &&
    host.layoutReady() &&
    host.isFile(file) &&
    host.fileAt(file.path) === file
  ) {
    if (event === 'create') host.tracker.created(file.path, file);
    else if (event === 'rename' && oldPath !== undefined)
      host.tracker.renamed(oldPath, file.path, file);
    else if (event === 'modify' || event === 'metadata') host.tracker.changed(file.path, file);
    else for (const path of paths) host.tracker.invalidate(path);
  } else if (!host.effectivePolicySelected())
    for (const path of paths) host.tracker.invalidate(path);
}

/** Translate an exact native event into the existing controller's retirement obligations. */
export function dispatchNativeSourceChange<T extends { path: string }>(
  file: { path: string },
  oldPath: string | undefined,
  fixtureChange = false,
  event: SourceEvent = 'metadata',
  host: NativeChangePort<T>,
): void {
  if (host.unloaded()) return;
  // Do this before consulting paths or notifying any other observer.  A
  // native event is not yet an accepted exact-version transition.
  host.retireLifecycle();
  const paths = oldPath === undefined ? [file.path] : [file.path, oldPath];
  updateLegacyMarking(file, oldPath, event, paths, host);
  // Pin concrete owners and immutable path values before any callback.
  const obligations = nativeSourceObligations(paths, host.owners());
  if (fixtureChange) {
    const affectsFixture = paths.some(
      (path) => path === FIXTURE_PATH || FIXTURE_PATH.startsWith(path + '/'),
    );
    const { probe, modal } = host.probeOwners();
    if (affectsFixture)
      obligations.push(
        () => probe?.cancel(),
        () => modal?.close(),
      );
  }
  host.invalidateSource(obligations);
  host.invalidatePreview();
}
