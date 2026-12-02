/** Reload-safe maps are separate per concrete resource owner. */
type DrainMap = Map<string, Promise<void>>;

export function reloadBarrierMap(name: string): DrainMap {
  const key = Symbol.for(name);
  const host = globalThis as typeof globalThis & Record<symbol, DrainMap | undefined>;
  return (host[key] ??= new Map<string, Promise<void>>());
}

/** Publish synchronously and retain rejection; a stale completion cannot clear a successor. */
export function publishDrain(map: DrainMap, key: string, barrier: Promise<void>): Promise<void> {
  map.set(key, barrier);
  void barrier.then(
    () => {
      if (map.get(key) === barrier) map.delete(key);
    },
    () => {
      /* Failed drain continues to deny replacement ownership. */
    },
  );
  return barrier;
}

export function trackReloadDrain(
  map: DrainMap,
  key: string,
  stopping: Promise<void>,
): Promise<void> {
  const prior = map.get(key);
  return publishDrain(
    map,
    key,
    prior ? Promise.all([prior, stopping]).then(() => undefined) : stopping,
  );
}
