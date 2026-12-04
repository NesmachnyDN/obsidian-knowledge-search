import { parseSettings, type SearchSettings } from './settings';
import { configuredGraph } from './graph-settings';
import type { SettingsLifecycleQueue } from './settings-lifecycle-queue';
import type { StandaloneEngine } from '../standalone/engine';
import type { SearchController } from './controller';

type SettingsTransactionPort = Readonly<{
  settings(): SearchSettings;
  unloaded(): boolean;
  purgeInFlight(): Promise<number> | undefined;
  persist(settings: SearchSettings): Promise<void>;
  load(): Promise<unknown>;
  publish(settings: SearchSettings): void;
  publishCommitted(settings: SearchSettings): void;
  fencePreparation(settings: SearchSettings): void;
  retireRuntime(settings: SearchSettings): void;
  finishFence(pending: boolean): void;
  controller: Pick<
    SearchController,
    'revokeRerankProfile' | 'assertSourceRetirementSettled' | 'status' | 'configure'
  >;
  layoutReady(): boolean;
  denseHostPresent(): boolean;
  standalone(): Pick<StandaloneEngine, 'cancel' | 'resume' | 'configureGraph'> | undefined;
  stopDense(): Promise<void>;
  attachDense(): void;
  stopIngestion(): Promise<void>;
  stopAdvanced(): Promise<void>;
  initializeAdvanced(): Promise<void>;
  invalidateStandalone(): void;
  stopStandalone(): Promise<void>;
  initializing(): Promise<void> | undefined;
  initializeStandalone(): Promise<void>;
}>;

/** The existing queue remains the only settings/native handoff owner. */
export function enqueueSettingsTransaction(
  queue: SettingsLifecycleQueue,
  change: (current: SearchSettings) => SearchSettings,
  host: SettingsTransactionPort,
): Promise<void> {
  if (host.unloaded()) return Promise.resolve();
  const task = queue.enqueue(async () => {
    if (host.purgeInFlight()) await host.purgeInFlight()!.catch(() => {});
    if (host.unloaded()) return;
    const settings = parseSettings(change(host.settings()));
    if (host.unloaded()) return;
    const recovering = queue.recovering;
    const repairing = queue.repairing;
    if (!recovering && JSON.stringify(settings) === JSON.stringify(host.settings())) return;
    // A view preference never revokes live requests, grants or index state.
    const { presentationMode: _oldMode, ...beforeRuntime } = host.settings();
    const { presentationMode: _newMode, ...afterRuntime } = settings;
    if (!recovering && JSON.stringify(beforeRuntime) === JSON.stringify(afterRuntime)) {
      await host.persist(settings);
      if (!host.unloaded()) host.publish(settings);
      return;
    }
    host.fencePreparation(settings);
    return persistAndApply(queue, settings, repairing, host);
  });
  return task;
}

async function persistAndApply(
  queue: SettingsLifecycleQueue,
  settings: SearchSettings,
  repairing: boolean,
  host: SettingsTransactionPort,
): Promise<void> {
  let handedOff = false;
  try {
    host.retireRuntime(settings);
    // Retirement publishes synchronous lifecycle observers. An observer
    // can unload this instance and start a replacement before persistence
    // has been reserved. Never start a new write after terminal unload.
    if (host.unloaded()) return;
    queue.reserveRuntimeBase(host.settings());
    try {
      await host.persist(settings);
    } catch (error) {
      // A rejection is not proof of rollback. Read the durable snapshot
      // while the admission fence is still closed; future edits start
      // from that snapshot, not from superseded role preferences.
      if (!host.unloaded()) {
        try {
          const durable = parseSettings(await host.load());
          if (!host.unloaded()) {
            if (
              !durable.enabled ||
              JSON.stringify(host.settings().ai.reranking) !== JSON.stringify(durable.ai.reranking)
            )
              host.controller.revokeRerankProfile();
            host.publish(durable);
          }
        } catch {
          // An unreadable/ambiguous store cannot authorize the old
          // runtime. Retain the requested snapshot for explicit retry.
          if (!host.unloaded()) host.publish(settings);
        }
      }
      throw error;
    }
    if (host.unloaded()) return;
    handedOff = true;
    return applyCommittedRuntime(queue, settings, repairing, host);
  } finally {
    if (!handedOff) host.finishFence(queue.runtimeApplicationPending);
  }
}

async function applyCommittedRuntime(
  queue: SettingsLifecycleQueue,
  settings: SearchSettings,
  repairing: boolean,
  host: SettingsTransactionPort,
): Promise<void> {
  try {
    // Persistence committed. Admission has remained fenced since the first
    // retirement; publish the persisted preferences before any fallible
    // teardown so recovery cannot resurrect the previous configuration.
    const before = queue.runtimeBase();
    const documentChanged =
      JSON.stringify(before.attachments) !== JSON.stringify(settings.attachments);
    queue.markRuntimeApplicationInterrupted();
    host.publishCommitted(settings);
    host.controller.assertSourceRetirementSettled();
    const wasPaused = host.controller.status().paused;
    host.controller.configure(settings.enabled, settings.paused);
    if (host.unloaded()) return;
    host.controller.assertSourceRetirementSettled();
    if (denseNeedsStop(repairing, documentChanged, before, settings)) {
      await host.stopDense();
    }
    if (host.unloaded()) return;
    host.controller.assertSourceRetirementSettled();
    if (changed(repairing, before.ingestion, settings.ingestion)) await host.stopIngestion();
    if (host.unloaded()) return;
    host.controller.assertSourceRetirementSettled();
    if (denseCanAttach(repairing, documentChanged, settings, host)) host.attachDense();
    if (changed(repairing, before.advanced, settings.advanced)) {
      await host.stopAdvanced();
      host.controller.assertSourceRetirementSettled();
      if (canStart(settings.advanced.enabled, host)) await host.initializeAdvanced();
    }
    if (host.unloaded()) return;
    host.controller.assertSourceRetirementSettled();
    if (standaloneNeedsRestart(repairing, documentChanged, before, settings)) {
      host.invalidateStandalone();
      await host.stopStandalone();
      await host.initializing();
      host.controller.assertSourceRetirementSettled();
      if (canStart(settings.enabled, host)) await host.initializeStandalone();
    } else if (pauseChanged(wasPaused, before, settings, host)) {
      if (settings.paused) host.standalone()!.cancel();
      else host.standalone()!.resume();
    }
    host.controller.assertSourceRetirementSettled();
    host.standalone()?.configureGraph(configuredGraph(settings.graph));
    queue.completeRuntimeApplication();
  } finally {
    // Successful retirement alone cannot reconcile a failed save or partial application.
    host.finishFence(queue.runtimeApplicationPending);
  }
}

function denseNeedsStop(
  repairing: boolean,
  documentChanged: boolean,
  before: SearchSettings,
  settings: SearchSettings,
): boolean {
  return repairing || documentChanged || before.ingestion.enabled !== settings.ingestion.enabled;
}
function changed(repairing: boolean, before: unknown, after: unknown): boolean {
  return repairing || JSON.stringify(before) !== JSON.stringify(after);
}
function denseCanAttach(
  repairing: boolean,
  documentChanged: boolean,
  settings: SearchSettings,
  host: SettingsTransactionPort,
): boolean {
  return (
    !repairing &&
    !documentChanged &&
    !settings.ingestion.enabled &&
    !!host.standalone() &&
    !host.denseHostPresent()
  );
}
function canStart(enabled: boolean, host: SettingsTransactionPort): boolean {
  return enabled && host.layoutReady() && !host.unloaded();
}
function standaloneNeedsRestart(
  repairing: boolean,
  documentChanged: boolean,
  before: SearchSettings,
  settings: SearchSettings,
): boolean {
  return repairing || documentChanged || before.enabled !== settings.enabled;
}
function pauseChanged(
  wasPaused: boolean,
  before: SearchSettings,
  settings: SearchSettings,
  host: SettingsTransactionPort,
): boolean {
  return (
    !!host.standalone() && (wasPaused !== settings.paused || before.paused !== settings.paused)
  );
}
