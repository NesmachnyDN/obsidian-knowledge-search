import { resolve } from 'node:path';
import { ApiDenseHost, type DensePolicyPort } from '../ai/dense-host';
import { DenseUiController } from '../ai/dense-ui-controller';
import { DenseMachine } from '../ai/dense-machine';
import { StandaloneError } from '../standalone/contracts';
import type { StandaloneEngine } from '../standalone/engine';
import type { BoundedVaultReader } from '../standalone/source';
import type { SourceNavigator } from './navigation';
import type { SearchSettings } from './settings';

type DenseNavigator = Pick<SourceNavigator<unknown>, 'invalidate' | 'open'>;
type DenseCompositionPort<T extends { path: string }> = Readonly<{
  engine(): StandaloneEngine | undefined;
  reader(): BoundedVaultReader | undefined;
  adapter(): unknown;
  isAdapter(value: unknown): value is { getBasePath(): string };
  fileAt(path: string): unknown;
  isFile(value: unknown): value is T;
  navigator(): DenseNavigator | undefined;
  unloaded(): boolean;
  settingsChanging(): boolean;
  settings(): Pick<SearchSettings, 'enabled' | 'paused' | 'ingestion' | 'attachments' | 'ai'>;
  sharedFence(): boolean;
  pathAllowed(path: string): boolean;
  scopeCurrent(): boolean;
  rootPath(): string | undefined;
  pluginId(): string;
  storageBarriers: ReadonlyMap<string, Promise<void>>;
  trackStorageDrain(work: Promise<void>, root?: string): Promise<void>;
  policySelected(): boolean;
  policyPort(): DensePolicyPort;
}>;

/** Composes the existing optional Dense owners; never admits a provider or owns index storage. */
export class DenseHostComposition<T extends { path: string }> {
  current?: ApiDenseHost;
  private retiringNavigator?: DenseNavigator;
  readonly ui: DenseUiController;
  readonly machine: DenseMachine;
  constructor(private readonly host: DenseCompositionPort<T>) {
    this.ui = new DenseUiController({
      host: () => (this.host.unloaded() || this.host.settingsChanging() ? undefined : this.current),
      sharedFence: () =>
        this.host.unloaded() || this.host.settingsChanging() || this.host.sharedFence(),
      revokeNavigation: () => this.host.navigator()?.invalidate(),
      captureNavigationRetirement: () => {
        const navigator = this.host.navigator();
        return () => navigator?.invalidate();
      },
      navigate: async (hit) => {
        if (this.host.unloaded() || this.host.settingsChanging())
          throw new StandaloneError('NAVIGATION_REJECTED');
        const navigator = this.host.navigator();
        if (!navigator) throw new StandaloneError('NAVIGATION_REJECTED');
        await navigator.open(hit);
      },
    });
    this.machine = new DenseMachine(this.ui, {
      host: () =>
        this.host.unloaded() ||
        this.host.settingsChanging() ||
        !this.host.settings().enabled ||
        this.host.settings().paused ||
        this.host.settings().ingestion.enabled ||
        this.host.settings().attachments?.enabled ||
        this.host.policySelected()
          ? undefined
          : this.current,
      preference: () => this.host.settings().ai.embedding,
    });
  }
  revoke(): void {
    this.ui.authority.revoke(() => {
      // Lexical navigation has its own revision even when both dense owners
      // are idle. Revoke it before any dense retirement can publish.
      // Retain an interrupted navigation owner; a newer instance cannot
      // substitute for it. D8 and UI retirement are independent obligations.
      const current = this.host.navigator();
      try {
        const retiring = this.retiringNavigator ?? current;
        this.retiringNavigator = retiring;
        retiring?.invalidate();
        this.retiringNavigator = undefined;
        if (current && current !== retiring) {
          this.retiringNavigator = current;
          current.invalidate();
          this.retiringNavigator = undefined;
        }
      } finally {
        try {
          this.machine.invalidate(false);
        } finally {
          this.ui.invalidate();
        }
      }
    });
  }
  attach(): void {
    const engine = this.host.engine(),
      reader = this.host.reader(),
      adapter = this.host.adapter();
    if (
      !engine ||
      !reader ||
      this.current ||
      this.host.unloaded() ||
      !this.host.settings().enabled ||
      this.host.settings().ingestion.enabled ||
      this.host.settings().attachments?.enabled ||
      !this.host.isAdapter(adapter)
    )
      return;
    this.current = new ApiDenseHost(
      engine,
      resolve(adapter.getBasePath()),
      reader.rootId,
      this.host.pluginId(),
      {
        config: () => this.host.settings().ai.embedding,
        admitStorage: async () => {
          await this.host.storageBarriers.get(resolve(adapter.getBasePath()));
        },
        enabled: () =>
          this.ui.authority.ownershipVisible() &&
          !this.host.unloaded() &&
          !this.host.settingsChanging() &&
          this.host.settings().enabled &&
          !this.host.settings().paused &&
          !this.host.settings().ingestion.enabled &&
          !this.host.settings().attachments?.enabled &&
          this.host.engine() === engine &&
          this.host.reader() === reader &&
          this.host.adapter() === adapter &&
          this.host.scopeCurrent(),
        allowedPath: (path) => {
          if (!this.host.pathAllowed(path)) return false;
          const file = this.host.fileAt(path);
          return (
            this.host.isFile(file) &&
            file.path === path &&
            this.host.reader() === reader &&
            this.host.engine() === engine &&
            this.host.pathAllowed(path)
          );
        },
      },
      Date.now,
      this.host.policyPort(),
    );
  }
  reserveClose(rootPath = this.host.rootPath()): {
    start: () => void;
    drain: Promise<void>;
  } {
    const host = this.current;
    if (!host) return { start: () => {}, drain: Promise.resolve() };
    // Reserve the barrier and detach the exact owner before any callback:
    // abort callbacks can synchronously unload or instantiate a replacement.
    let complete!: (value: PromiseLike<void>) => void, fail!: (error: unknown) => void;
    const reserved = new Promise<void>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    const drain = this.host.trackStorageDrain(reserved, rootPath);
    this.current = undefined;
    let started = false;
    return {
      drain,
      start: () => {
        if (started) return;
        started = true;
        try {
          complete(host.close());
        } catch (error) {
          fail(error);
        }
      },
    };
  }
  async stop(): Promise<void> {
    const close = this.reserveClose();
    close.start();
    await close.drain;
  }
}
