import type { SearchSettings } from './settings';

type PersistencePort = Readonly<{
  unloaded(): boolean;
  save(settings: SearchSettings): Promise<void>;
}>;

/** The supplied reload map is the original owner of the durable write barrier. */
export function persistQueuedSettings(
  barriers: Map<string, Promise<void>>,
  key: string | undefined,
  settings: SearchSettings,
  host: PersistencePort,
): Promise<void> {
  const prior = key === undefined ? undefined : barriers.get(key);
  // Only persistence, not the later storage-owner drain, blocks reload.
  const writing = Promise.resolve(prior).then(() => {
    // A queued write is not an admitted write. Unload may happen while
    // waiting for the previous barrier (or before this microtask runs).
    if (!host.unloaded()) return host.save(settings);
  });
  if (key !== undefined) {
    const barrier = writing.then(
      () => undefined,
      () => undefined,
    );
    barriers.set(key, barrier);
    void barrier.then(() => {
      if (barriers.get(key) === barrier) barriers.delete(key);
    });
  }
  return writing;
}
