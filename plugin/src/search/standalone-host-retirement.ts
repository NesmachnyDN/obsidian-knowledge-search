import { trackReloadDrain } from '../reload-barrier';
import { StandaloneError } from '../standalone/contracts';
import type { RootedNativeLease } from './standalone-host-startup';
import type { StandaloneEngine } from '../standalone/engine';
import type { BoundedVaultReader } from '../standalone/source';
import type { SourceNavigator } from './navigation';
import type { SearchController } from './controller';

type ReservedClose = Readonly<{ start(): void; drain: Promise<void> }>;
type RetiringSource = Readonly<{
  engine?: Pick<StandaloneEngine, 'close'>;
  reader?: Pick<BoundedVaultReader, 'rootId' | 'hardSearchScope' | 'drainRetired'>;
  navigator?: Pick<SourceNavigator<unknown>, 'dispose' | 'drainDisposed'>;
  exclusions?: Pick<RootedNativeLease, 'rootPath' | 'dispose'>;
}>;
type RetirementPort = Readonly<{
  owner: Readonly<{ initializing: Promise<void> | undefined; reserveRetirement(): RetiringSource }>;
  rootBarriers: Map<string, Promise<void>>;
  pathBarriers: Map<string, Promise<void>>;
  controller: Pick<SearchController, 'invalidateSource' | 'detach' | 'drainSourceRetirement'>;
  reserveLifecycle(): ReservedClose;
  reserveDense(rootPath?: string): ReservedClose;
  invalidatePreview(): void;
}>;

export async function stopNativeStandalone(
  nativeRetirement: boolean,
  fromStartup: boolean,
  host: RetirementPort,
): Promise<void> {
  const startup = fromStartup ? undefined : host.owner.initializing;
  const { navigator, engine, reader, exclusions } = host.owner.reserveRetirement();
  const { hasSourceOwner, closing, complete } = reserveSourceDrain(
    { navigator, engine, reader, exclusions },
    host,
  );
  let failure = false,
    leaseFailure = false;
  try {
    exclusions?.dispose();
  } catch {
    failure = true;
    leaseFailure = true;
  }
  if (nativeRetirement) {
    try {
      host.controller.invalidateSource([]);
    } catch {
      failure = true;
    }
  }
  const lifecycle = host.reserveLifecycle();
  const dense = host.reserveDense(exclusions?.rootPath);
  const drain = dense.drain.catch(() => {
    /* optional AI storage barrier remains closed */
  });
  try {
    host.controller.detach();
  } catch {
    failure = true;
  }
  host.invalidatePreview();
  try {
    navigator?.dispose();
  } catch {
    failure = true;
  }
  dense.start();
  if (hasSourceOwner) {
    complete(
      settleSource(
        { navigator, engine, reader, exclusions },
        startup,
        nativeRetirement,
        failure,
        leaseFailure,
        host,
      ),
    );
  }
  lifecycle.start();
  void lifecycle.drain.catch(() => {});
  const results = await Promise.allSettled(nativeRetirement ? [closing] : [closing, drain]);
  if (failure || results.some((result) => result.status === 'rejected'))
    throw new StandaloneError('INTERNAL_FAILURE');
}

function reserveSourceDrain(retiring: RetiringSource, host: RetirementPort) {
  // Reserve the existing source-owner barrier before disposal, abort
  // callbacks, observer notification or any physical drain.
  const { engine, reader, navigator, exclusions } = retiring;
  const hasSourceOwner = !!exclusions || !!engine || !!navigator || !!reader;
  let complete!: (value: PromiseLike<void>) => void;
  const closing = hasSourceOwner
    ? new Promise<void>((resolve) => {
        complete = resolve;
      })
    : Promise.resolve();
  if (hasSourceOwner && reader) trackReloadDrain(host.rootBarriers, reader.rootId, closing);
  // Startup can retire before its rootId is available, or while the
  // worker/store is being constructed. Fence replacement by path as well.
  if (exclusions) trackReloadDrain(host.pathBarriers, exclusions.rootPath, closing);
  return { hasSourceOwner, closing, complete };
}

function settleSource(
  retiring: RetiringSource,
  startup: Promise<void> | undefined,
  nativeRetirement: boolean,
  failure: boolean,
  leaseFailure: boolean,
  host: RetirementPort,
): Promise<void> {
  const { engine, navigator, reader } = retiring;
  const settle = async (action: () => void | Promise<void>): Promise<void> => {
    await action();
  };
  return Promise.allSettled([
    settle(() => engine?.close()),
    settle(() => navigator?.drainDisposed()),
    settle(() =>
      reader?.hardSearchScope && 'current' in reader.hardSearchScope
        ? reader.drainRetired()
        : undefined,
    ),
    settle(() => startup),
  ]).then(async (results) => {
    // A reentrant native retirement can join the synchronous source
    // wave that invoked it. Its running flag is not a failed obligation.
    // Observe the existing ledger only after that wave and the exact
    // physical owner have settled; retain all genuine failures.
    if (nativeRetirement) await host.controller.drainSourceRetirement();
    if (
      leaseFailure ||
      (nativeRetirement && failure) ||
      results.some((result) => result.status === 'rejected')
    )
      throw new StandaloneError('INTERNAL_FAILURE');
  });
}
