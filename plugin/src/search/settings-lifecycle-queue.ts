import type { SearchSettings } from './settings';

/**
 * Owns the one settings/native-handoff promise chain and the state which must
 * survive a committed-but-interrupted runtime application.  The plugin keeps
 * host retirement and effect ordering: this owner has no controller or host
 * authority and receives persistence through a narrow port.
 */
export class SettingsLifecycleQueue {
  private tail: Promise<void> = Promise.resolve();
  private settingsRuntimeBase?: SearchSettings;
  private settingsApplyInterrupted = false;

  /** The settled tail is retained for host unload/reload test synchronization. */
  get settled(): Promise<void> {
    return this.tail;
  }

  enqueue(
    operation: () => Promise<void> | void,
    onRejected: (reason: unknown) => void | PromiseLike<void> = () => {},
  ): Promise<void> {
    const task = this.tail.then(operation);
    // This is intentionally the exact native queue shape: the rejection
    // handler owns the stored tail.  If it throws, the next writer observes
    // that rejection rather than silently being admitted after a failed
    // handoff report.
    this.tail = task.catch(onRejected);
    return task;
  }

  get recovering(): boolean {
    return this.settingsRuntimeBase !== undefined;
  }

  get repairing(): boolean {
    return this.settingsApplyInterrupted;
  }

  reserveRuntimeBase(settings: SearchSettings): SearchSettings {
    this.settingsRuntimeBase ??= settings;
    return this.settingsRuntimeBase;
  }

  runtimeBase(): SearchSettings {
    const before = this.settingsRuntimeBase;
    if (!before) throw new Error('settings runtime base was not reserved');
    return before;
  }

  markRuntimeApplicationInterrupted(): void {
    this.settingsApplyInterrupted = true;
  }

  completeRuntimeApplication(): void {
    this.settingsRuntimeBase = undefined;
    this.settingsApplyInterrupted = false;
  }

  get runtimeApplicationPending(): boolean {
    return this.settingsRuntimeBase !== undefined;
  }
}
