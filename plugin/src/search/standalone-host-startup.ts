import { join, resolve } from 'node:path';
import { FileSystemAdapter, type App, type TFile } from 'obsidian';
import { trustedVaultRoot } from '../advanced/source';
import { StandaloneEngine } from '../standalone/engine';
import { BoundedVaultReader, privateIndexPath } from '../standalone/source';
import { GenerationStore } from '../standalone/storage';
import { WorkerMarkdownParser } from '../standalone/worker';
import { createVerifiedAttachmentPort, type AttachmentPort } from '../standalone/attachment-port';
import { StandaloneError, validDocumentPath } from '../standalone/contracts';
import { obsidianAttachmentLinks, obsidianNavigator } from './obsidian-navigation';
import type { SourceNavigator } from './navigation';
import type { NativeExclusionLease } from './native-exclusions';
import type { SearchSettings } from './settings';
import type { SearchController } from './controller';
import type { StandaloneHostLifecycleOwner } from '../standalone/host-lifecycle-owner';

export type RootedNativeLease = NativeExclusionLease & {
  readonly rootPath: string;
};
export type NativeStandaloneOwner = StandaloneHostLifecycleOwner<
  StandaloneEngine,
  BoundedVaultReader,
  SourceNavigator<TFile>,
  RootedNativeLease
>;

type StartupPort = Readonly<{
  owner: Pick<
    NativeStandaloneOwner,
    | 'lifecycleRevision'
    | 'nativeExclusions'
    | 'installExclusions'
    | 'standalone'
    | 'sourceReader'
    | 'startAdopted'
  >;
  app(): App;
  unloaded(): boolean;
  settings(): SearchSettings;
  pluginId(): string;
  rootBarriers: ReadonlyMap<string, Promise<void>>;
  pathBarriers: ReadonlyMap<string, Promise<void>>;
  captureExclusions(adapter: FileSystemAdapter, root: string): RootedNativeLease;
  rememberRoot(rootId: string): void;
  controller: Pick<
    SearchController,
    'sharedAuthorityTransition' | 'basicNavigationTransition' | 'attach' | 'configure'
  >;
  attachDense(): void;
  finishStart(engine: StandaloneEngine): void;
  stop(nativeRetirement: boolean, fromStartup: boolean): Promise<void>;
  publishFailure(code: string): void;
}>;

export async function startNativeStandalone(revision: number, host: StartupPort): Promise<void> {
  const valid = () => validStartup(revision, host);
  const adapter = host.app().vault.adapter;
  let exclusions: RootedNativeLease | undefined;
  try {
    if (!(adapter instanceof FileSystemAdapter))
      throw new StandaloneError('UNSUPPORTED_FILESYSTEM');
    const root = adapter.getBasePath();
    await host.pathBarriers.get(resolve(root));
    if (!valid()) return;
    // Install the exact lease before asynchronous reader creation. A
    // callback during capture itself fails capture before any source I/O.
    exclusions = host.captureExclusions(adapter, root);
    if (!valid()) {
      exclusions.dispose();
      return;
    }
    host.owner.installExclusions(exclusions);
    const live = () => currentLease(valid, exclusions!, host);
    const documentConfig = attachmentConfiguration(host);
    const provider = await BoundedVaultReader.openWithScope(
      root,
      () => enumerateSources(host, !!documentConfig),
      exclusions.scope,
      !!documentConfig,
    );
    if (!live()) return;
    host.rememberRoot(provider.rootId);
    await host.rootBarriers.get(provider.rootId);
    if (!live()) return;
    await host.pathBarriers.get(resolve(root));
    if (!live()) return;
    const store = await GenerationStore.open(
      privateIndexPath(root, provider.rootId, host.pluginId()),
      provider.rootId,
    );
    if (!live()) return;
    return startWithStore(root, provider, store, documentConfig, exclusions, live, valid, host);
  } catch (error) {
    return failStartup(error, valid, host);
  }
}

async function failStartup(error: unknown, valid: () => boolean, host: StartupPort): Promise<void> {
  if (!valid()) return; // exact retirement already owns shutdown/recovery
  const code = error instanceof StandaloneError ? error.code : 'INITIALIZATION_FAILED';
  try {
    await host.stop(false, true);
  } catch {
    /* retained failed physical barrier remains authoritative */
  }
  if (valid()) {
    host.publishFailure(code);
    host.controller.configure(host.settings().enabled, host.settings().paused, code);
  }
}

function validStartup(revision: number, host: StartupPort): boolean {
  return !host.unloaded() && host.settings().enabled && revision === host.owner.lifecycleRevision;
}
function currentLease(
  valid: () => boolean,
  exclusions: RootedNativeLease,
  host: StartupPort,
): boolean {
  return valid() && host.owner.nativeExclusions === exclusions && exclusions.scope.current();
}
function attachmentConfiguration(host: StartupPort): SearchSettings['attachments'] {
  return host.settings().attachments?.enabled
    ? structuredClone(host.settings().attachments)
    : undefined;
}
function enumerateSources(host: StartupPort, documents: boolean): string[] {
  return documents
    ? host
        .app()
        .vault.getFiles()
        .filter((file) => validDocumentPath(file.path))
        .map((file) => file.path)
    : host
        .app()
        .vault.getMarkdownFiles()
        .map((file) => file.path);
}
function unavailableAttachmentPort(): AttachmentPort {
  const unavailable = async () => {
    throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
  };
  return {
    projectionCompatibility: unavailable,
    parse: unavailable,
    verify: unavailable,
    close: async () => {},
  };
}
function attachmentLinks(
  config: SearchSettings['attachments'],
  host: StartupPort,
  live: () => boolean,
  exclusions: RootedNativeLease,
) {
  return config
    ? obsidianAttachmentLinks(host.app(), (path) => live() && exclusions.scope.allows(path))
    : undefined;
}
function currentPair(
  live: () => boolean,
  engine: StandaloneEngine,
  provider: BoundedVaultReader,
  host: StartupPort,
): boolean {
  return live() && host.owner.standalone === engine && host.owner.sourceReader === provider;
}

async function startWithStore(
  root: string,
  provider: BoundedVaultReader,
  store: GenerationStore,
  documentConfig: SearchSettings['attachments'],
  exclusions: RootedNativeLease,
  live: () => boolean,
  valid: () => boolean,
  host: StartupPort,
): Promise<void> {
  // Keep the failure retirement in this continuation; do not await a rejected
  // construction/startup promise in the outer orchestration before revoking.
  try {
    let attachments: AttachmentPort | undefined;
    if (documentConfig) {
      try {
        const trusted = await trustedVaultRoot(root);
        if (trusted.id !== provider.rootId) throw new StandaloneError('VAULT_IDENTITY_CHANGED');
        if (!live()) return;
        attachments = createVerifiedAttachmentPort(trusted, host.pluginId(), documentConfig);
      } catch {
        if (!live()) return;
        attachments = unavailableAttachmentPort();
      }
    }
    const parser = new WorkerMarkdownParser(
      join(root, host.app().vault.configDir, 'plugins', host.pluginId(), 'standalone-worker.js'),
    );
    let engine: StandaloneEngine;
    try {
      engine = new StandaloneEngine(
        provider,
        store,
        parser,
        undefined,
        undefined,
        attachments,
        attachmentLinks(documentConfig, host, live, exclusions),
      );
    } catch (error) {
      await Promise.allSettled([parser.close(), attachments?.close()]);
      throw error;
    }
    // Worker construction is an effectful boundary.
    if (!live()) {
      await engine.close();
      return;
    }
    const current = () => currentPair(live, engine, provider, host);
    const startup = host.owner.startAdopted(
      engine,
      provider,
      () =>
        obsidianNavigator(
          host.app(),
          provider,
          () => !live() || host.controller.sharedAuthorityTransition(),
          () => !live() || host.controller.basicNavigationTransition(),
          (hit) => engine.verifyAttachmentHit(hit),
        ),
      current,
      [() => host.attachDense(), () => host.controller.attach(engine)],
      () => engine.start(),
    );
    if (!startup) return;
    await startup;
    if (!current()) return;
    host.finishStart(engine);
  } catch (error) {
    return failStartup(error, valid, host);
  }
}
