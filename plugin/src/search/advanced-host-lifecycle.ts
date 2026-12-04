import { resolve } from 'node:path';
import type { AdvancedConfig, AdvancedHealthBridge } from '../advanced/health';
import { trackReloadDrain } from '../reload-barrier';
import type { AdvancedIngestionManager } from '../advanced/manager';
import type { AdvancedRetrievalManager } from '../advanced/retrieval-manager';
import { IngestError } from '../advanced/protocol';

type AdvancedLifecyclePort = Readonly<{
  health: Pick<AdvancedHealthBridge, 'start' | 'stop' | 'blockOnPriorShutdown'>;
  barriers: Map<string, Promise<void>>;
  adapter(): { getBasePath(): string } | undefined;
  layoutReady(): boolean;
  unloaded(): boolean;
  preference(): AdvancedConfig;
}>;

/** Owns the single host startup promise; the bridge still owns its process. */
export class AdvancedHostLifecycle {
  private starting?: Promise<void>;
  constructor(private readonly host: AdvancedLifecyclePort) {}
  get startup(): Promise<void> | undefined {
    return this.starting;
  }
  stop(): Promise<void> {
    const stopping = this.host.health.stop();
    const adapter = this.host.adapter();
    if (!adapter) return stopping;
    const key = resolve(adapter.getBasePath());
    return trackReloadDrain(this.host.barriers, key, stopping);
  }
  private async advancedAdmissionAllowed(): Promise<boolean> {
    const adapter = this.host.adapter();
    if (adapter) {
      try {
        await this.host.barriers.get(resolve(adapter.getBasePath()));
      } catch {
        this.host.health.blockOnPriorShutdown();
        return false;
      }
    }
    return !this.host.unloaded() && this.host.preference().enabled;
  }
  /** Advanced is an independent explicit opt-in; a healthy transport is not a dense-ready leg. */
  initialize(): Promise<void> {
    if (!this.host.layoutReady() || this.host.unloaded() || !this.host.preference().enabled)
      return Promise.resolve();
    if (this.starting) return this.starting;
    const config = { ...this.host.preference() };
    this.starting = (async () => {
      if (
        (await this.advancedAdmissionAllowed()) &&
        JSON.stringify(config) === JSON.stringify(this.host.preference())
      )
        await this.host.health.start(config);
    })().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }
  async check(): Promise<void> {
    if (this.host.unloaded() || !this.host.preference().enabled) return;
    await this.starting;
    if (await this.advancedAdmissionAllowed()) await this.host.health.start(this.host.preference());
  }
}

export function stopAdvancedIngestion(
  ingestion: Pick<AdvancedIngestionManager, 'stop'>,
  retrieval: Pick<AdvancedRetrievalManager, 'releaseStorage'>,
  trackStorageDrain: (work: Promise<void>) => Promise<void>,
): Promise<void> {
  // Both concrete managers must drain even when one rejects.
  const stopping = Promise.allSettled([
    Promise.resolve().then(() => retrieval.releaseStorage()),
    Promise.resolve().then(() => ingestion.stop()),
  ]).then((results) => {
    if (results.some((result) => result.status === 'rejected'))
      throw new IngestError('ADVANCED_UNAVAILABLE');
  });
  return trackStorageDrain(stopping);
}
