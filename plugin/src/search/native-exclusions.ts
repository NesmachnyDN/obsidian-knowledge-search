import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { hash, StandaloneError } from '../standalone/contracts';
import {
  liveRevocationSignal,
  validHardScopePath,
  type HardSearchScope,
  type RevocableHardSearchScope,
} from '../standalone/hard-search-scope';

/** Compatibility is deliberately restricted to the measured host release.
 * This boundary is the only consumer of the undocumented native methods. */
export const NATIVE_EXCLUSION_COMPAT_VERSION = '1.15.1';
const MAX_RULES = 256,
  MAX_RULE_BYTES = 32768;
type NativeVault = {
  getConfig(key: string): unknown;
  on(event: 'config-changed', callback: () => void): unknown;
  offref(ref: unknown): void;
};
type NativeMetadata = {
  isUserIgnored(path: string): unknown;
  userIgnoreFilters: unknown;
};
export type NativeExclusionHost = Readonly<{ vault: unknown; metadataCache: unknown }>;
export type NativeExclusionPlatform = Readonly<{
  version: string;
  desktop: boolean;
  linux: boolean;
}>;
export type NativeExclusionRetirement = 'event' | 'invalid' | 'dispose';
export type NativeExclusionLease = Readonly<{
  scope: RevocableHardSearchScope;
  dispose(): void;
}>;
type RootedNativeLease = NativeExclusionLease & { readonly rootPath: string };

/** Pins the native app, vault, metadata and adapter for a single source lease. */
export function captureNativeHostLease(
  readApp: () => { vault: { adapter: unknown }; metadataCache: unknown },
  adapter: { getBasePath(): string },
  root: string,
  platform: () => NativeExclusionPlatform,
  retire: (lease: RootedNativeLease, reason: NativeExclusionRetirement) => void,
): RootedNativeLease {
  const app = readApp(),
    vault = app.vault,
    metadata = app.metadataCache;
  const current = () =>
    readApp() === app &&
    app.vault === vault &&
    app.metadataCache === metadata &&
    vault.adapter === adapter &&
    adapter.getBasePath() === root;
  let lease: RootedNativeLease | undefined;
  const captured = captureNativeExclusions(
    {
      get vault() {
        return current() ? vault : undefined;
      },
      get metadataCache() {
        return current() ? metadata : undefined;
      },
    },
    platform(),
    (reason) => {
      if (lease) retire(lease, reason);
    },
  );
  lease = Object.freeze({ ...captured, rootPath: resolve(root) });
  return lease;
}

const invalid = (): StandaloneError => new StandaloneError('SEARCH_SCOPE_INVALID');
const object = (value: unknown): value is object => value !== null && typeof value === 'object';

function snapshotRules(
  vault: NativeVault,
  get: NativeVault['getConfig'],
): { serialized: string; count: number } {
  const raw = get.call(vault, 'userIgnoreFilters');
  if (raw === null) return { serialized: 'default', count: 0 };
  if (!Array.isArray(raw) || raw.length > MAX_RULES) throw invalid();
  const values = [...raw];
  if (
    !values.every(
      (value) =>
        typeof value === 'string' &&
        value.length <= 1024 &&
        Buffer.byteLength(value) <= 1024 &&
        Buffer.from(value, 'utf8').toString('utf8') === value &&
        !/[\0\r\n]/.test(value),
    )
  )
    throw invalid();
  const serialized = JSON.stringify(values);
  if (Buffer.byteLength(serialized) > MAX_RULE_BYTES) throw invalid();
  return { serialized, count: values.length };
}

/** The live native matcher is usable only under a revocable captured revision.
 * Even an empty native scope must be checked for currency by its owner. */
export function captureNativeExclusions(
  host: NativeExclusionHost,
  platform: NativeExclusionPlatform,
  onRetired: (reason: NativeExclusionRetirement) => void,
  base?: HardSearchScope,
): NativeExclusionLease {
  const native = (() => {
    try {
      const vault = host.vault,
        metadata = host.metadataCache;
      if (
        platform.version !== NATIVE_EXCLUSION_COMPAT_VERSION ||
        platform.desktop !== true ||
        platform.linux !== true ||
        !object(vault) ||
        !object(metadata)
      )
        throw invalid();
      const v = vault as NativeVault,
        m = metadata as NativeMetadata;
      const get = v.getConfig,
        match = m.isUserIgnored,
        on = v.on,
        off = v.offref;
      if (
        typeof get !== 'function' ||
        typeof match !== 'function' ||
        typeof on !== 'function' ||
        typeof off !== 'function'
      )
        throw invalid();
      return { vault: v, metadata: m, get, match, on, off };
    } catch {
      throw invalid();
    }
  })();
  const { vault, metadata, get, match, on, off } = native;
  const retirement = new AbortController();
  const retirementSignal = retirement.signal;
  const retired = () => !liveRevocationSignal(retirementSignal);
  let disposed = false,
    ref: unknown;
  const retire = (reason: NativeExclusionRetirement): void => {
    if (retired()) return;
    retirement.abort();
    // The logical seal precedes any possibly reentrant host callback.
    try {
      onRetired(reason);
    } catch {
      /* The seal still holds if the observer fails. */
    }
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    retire('dispose');
    if (ref !== undefined && ref !== null) {
      try {
        off.call(vault, ref);
      } catch {
        throw invalid();
      }
    }
  };
  try {
    ref = on.call(vault, 'config-changed', () => retire('event'));
    if (ref === undefined || ref === null || retired()) throw invalid();
    const rules = snapshotRules(vault, get);
    const filters = metadata.userIgnoreFilters;
    // The observed native default uses null for both the getter and
    // compiled filters; explicit empty uses two empty arrays.
    const nativeDefault = rules.serialized === 'default';
    if (
      nativeDefault
        ? filters !== null
        : !Array.isArray(filters) || filters.length !== rules.count || ![...filters].every(object)
    )
      throw invalid();
    const entries = Array.isArray(filters) ? [...filters] : [];
    const revision = hash(
      JSON.stringify([
        'oks-native-exclusion-v1',
        platform.version,
        randomUUID(),
        rules.serialized,
        base?.revision ?? null,
      ]),
    );
    const current = (): boolean => {
      if (retired()) return false;
      try {
        if (
          host.vault !== vault ||
          host.metadataCache !== metadata ||
          vault.getConfig !== get ||
          vault.on !== on ||
          vault.offref !== off ||
          metadata.isUserIgnored !== match
        )
          throw invalid();
        const next = snapshotRules(vault, get);
        if (
          host.vault === vault &&
          host.metadataCache === metadata &&
          vault.getConfig === get &&
          vault.on === on &&
          vault.offref === off &&
          metadata.isUserIgnored === match &&
          metadata.userIgnoreFilters === filters &&
          (nativeDefault
            ? filters === null
            : Array.isArray(filters) &&
              filters.length === entries.length &&
              entries.every((entry, i) => filters[i] === entry)) &&
          next.serialized === rules.serialized &&
          !retired()
        )
          return true;
      } catch {
        /* Unknown native state is never permission. */
      }
      retire('invalid');
      return false;
    };
    const scope = Object.freeze({
      revision,
      hasExclusions: rules.count > 0 || base?.hasExclusions === true,
      current,
      retirementSignal,
      allows(path: unknown): boolean {
        if (!validHardScopePath(path) || !current()) return false;
        try {
          if (base && !base.allows(path)) return false;
          const excluded = match.call(metadata, path);
          if (typeof excluded !== 'boolean') throw invalid();
          return current() && excluded === false;
        } catch {
          retire('invalid');
          return false;
        }
      },
    });
    if (!current()) throw invalid();
    return Object.freeze({ scope, dispose });
  } catch {
    try {
      dispose();
    } catch {
      /* An invalid capture remains sealed. */
    }
    throw invalid();
  }
}
