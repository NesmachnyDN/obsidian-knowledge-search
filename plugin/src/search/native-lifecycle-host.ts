import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { FreshLifecycleObserver } from '../ai/generation-policy-host';
import type { NewMaterialTracker } from '../ai/new-material-tracker';
import { NativeLifecycleOwner, type NativeBaselinePreview } from '../ai/native-lifecycle-owner';
import type { BoundedVaultReader } from '../standalone/source';
import { hash } from '../standalone/contracts';
import { publishDrain } from '../reload-barrier';
import type { SearchSettings } from './settings';

type BaselineModal = Readonly<{ open(): void; close(): void }>;
type NativeVault = Readonly<{ adapter: unknown; getAbstractFileByPath(path: string): unknown }>;
type NativeLifecyclePort<T extends { path: string }> = Readonly<{
  identity: object;
  vault(): NativeVault;
  isAdapter(value: unknown): value is { getBasePath(): string };
  isFile(value: unknown): value is T;
  reader(): BoundedVaultReader | undefined;
  unloaded(): boolean;
  layoutReady(): boolean;
  settingsChanging(): boolean;
  revision(): number;
  settings(): Pick<SearchSettings, 'enabled' | 'effectivePolicy' | 'markingRules'>;
  pluginId(): string;
  barriers: Map<string, Promise<void>>;
  russian(): boolean;
  notify(ru: boolean, code: string): void;
  createModal(
    owner: NativeLifecycleOwner<T>,
    preview: NativeBaselinePreview,
    ru: boolean,
    notify: (code: string) => void,
    finished: () => void,
  ): BaselineModal;
}>;

/** One host binding for the historical lifecycle; ledger/proofs remain with NativeLifecycleOwner. */
export class NativeLifecycleHost<T extends { path: string }> {
  private binding?: { owner: NativeLifecycleOwner<T>; key: string; revision: string };
  private baselineModal?: BaselineModal;
  private baselineOpening = false;
  constructor(
    private readonly tracker: NewMaterialTracker<T>,
    private readonly host: NativeLifecyclePort<T>,
  ) {}
  /** Structural owner identity is safe to query even during its own physical read. */
  private currentLifecycleEvidenceRevision(scopeId: string): string | null {
    const binding = this.binding,
      reader = this.host.reader();
    if (!binding || !reader || reader.rootId !== scopeId || this.host.unloaded()) return null;
    const readiness = binding.owner.readiness();
    return (readiness === 'restored' || readiness === 'admitted') &&
      this.binding === binding &&
      this.host.reader() === reader
      ? binding.revision
      : null;
  }
  readonly observer: FreshLifecycleObserver = {
    revision: (scopeId) => this.currentLifecycleEvidenceRevision(scopeId),
    observe: async (scopeId, revision, requests, signal) => {
      const binding = this.binding,
        reader = this.host.reader();
      if (
        signal.aborted ||
        !binding ||
        !reader ||
        this.currentLifecycleEvidenceRevision(scopeId) !== revision
      )
        return null;
      const result = await binding.owner.observeCommittedLifecycle(requests);
      return !signal.aborted &&
        this.binding === binding &&
        this.host.reader() === reader &&
        this.currentLifecycleEvidenceRevision(scopeId) === revision &&
        result.ok
        ? result.observations
        : null;
    },
  };
  start(reader: BoundedVaultReader, root: string, revision: number): void {
    const vault = this.host.vault(),
      adapter = vault.adapter;
    if (
      !this.host.isAdapter(adapter) ||
      this.host.unloaded() ||
      this.host.reader() !== reader ||
      adapter.getBasePath() !== root ||
      this.binding ||
      this.host.settings().effectivePolicy
    )
      return;
    const owner = new NativeLifecycleOwner(this.tracker);
    const rootPath = resolve(root),
      pluginId = this.host.pluginId();
    const key = JSON.stringify([rootPath, pluginId]);
    const binding = { owner, key, revision: hash(randomUUID()) };
    this.binding = binding;
    const rulesRevision = hash(JSON.stringify(this.host.settings().markingRules ?? null));
    // Optional restoration may wait for a prior lifecycle drain, never for
    // Basic Search. Capture the owner before any asynchronous work begins.
    void owner
      .start({
        context: {
          rootId: reader.rootId,
          scopeId: reader.rootId,
          rulesRevision,
          host: this.host.identity,
          session: {},
        },
        reader,
        rootPath,
        pluginId,
        priorDrain: this.host.barriers.get(key),
        current: () =>
          !this.host.unloaded() &&
          this.host.layoutReady() &&
          this.host.settings().enabled &&
          !this.host.settingsChanging() &&
          this.host.revision() === revision &&
          this.host.reader() === reader &&
          this.host.vault() === vault &&
          vault.adapter === adapter &&
          adapter.getBasePath() === root &&
          this.host.pluginId() === pluginId &&
          hash(JSON.stringify(this.host.settings().markingRules ?? null)) === rulesRevision &&
          this.binding === binding,
        resolveNativeOwner: (path) => {
          const file = vault.getAbstractFileByPath(path);
          return this.host.isFile(file) && file.path === path ? file : null;
        },
      })
      .catch(() => {
        /* any failed release remains in the owner's drain */
      });
  }
  /** Host command only: preview and confirmation stay bound to one native owner. */
  async openInitialBaselinePreview(): Promise<void> {
    if (this.host.unloaded() || this.baselineModal || this.baselineOpening) return;
    const owner = this.binding?.owner,
      ru = this.host.russian();
    const notify = (code: string) => {
      if (!this.host.unloaded())
        try {
          this.host.notify(ru, code);
        } catch {
          /* optional UI */
        }
    };
    if (!owner) {
      notify('unavailable');
      return;
    }
    this.baselineOpening = true;
    try {
      const readiness = owner.readiness();
      if (readiness !== 'fresh' && readiness !== 'uninitialized') {
        notify(readiness === 'admitted' ? 'already-admitted' : readiness);
        return;
      }
      const result = await owner.prepareBaselinePreview();
      if (!result.ok) {
        notify(result.reason);
        return;
      }
      this.presentBaseline(owner, result.preview, ru, notify);
    } catch {
      owner.retire();
      void owner.close().catch(() => {});
      notify('verification-failed');
    } finally {
      this.baselineOpening = false;
    }
  }
  private presentBaseline(
    owner: NativeLifecycleOwner<T>,
    preview: NativeBaselinePreview,
    ru: boolean,
    notify: (code: string) => void,
  ): void {
    if (
      this.host.unloaded() ||
      this.binding?.owner !== owner ||
      owner.baselinePreviewRemainingMs(preview) <= 0
    ) {
      owner.cancelBaselinePreviewOutcome(preview);
      notify('retired');
      return;
    }
    const modal = this.host.createModal(owner, preview, ru, notify, () => {
      if (this.baselineModal === modal) this.baselineModal = undefined;
    });
    this.baselineModal = modal;
    try {
      modal.open();
    } catch {
      owner.cancelBaselinePreviewOutcome(preview);
      this.baselineModal = undefined;
      notify('verification-failed');
    }
  }
  retire(): void {
    const owner = this.binding?.owner;
    owner?.retire();
    try {
      this.baselineModal?.close();
    } catch {
      /* optional UI cannot block retirement */
    }
    void owner?.close().catch(() => {});
  }
  reserveClose(): { start: () => void; drain: Promise<void> } {
    const binding = this.binding;
    this.binding = undefined;
    if (!binding) return { start: () => {}, drain: Promise.resolve() };
    const { owner, key } = binding;
    let begin!: (value: PromiseLike<void>) => void, fail!: (reason: unknown) => void;
    const drain = new Promise<void>((resolve, reject) => {
      begin = resolve;
      fail = reject;
    });
    const prior = this.host.barriers.get(key);
    // Retain a previous drain, including failure, rather than overwriting it
    // with an owner that never obtained the underlying lock.
    publishDrain(
      this.host.barriers,
      key,
      Promise.all([prior, drain]).then(() => undefined),
    );
    owner.retire();
    try {
      this.baselineModal?.close();
    } catch {
      /* optional UI cannot block drain */
    }
    let started = false;
    return {
      drain,
      start: () => {
        if (started) return;
        started = true;
        try {
          begin(owner.close());
        } catch (error) {
          fail(error);
        }
      },
    };
  }
  clearPresentation(): void {
    this.baselineModal = undefined;
  }
}
