import type { AdvancedRetrievalStore } from '../advanced/retrieval-storage';
import type { StandaloneEngine } from '../standalone/engine';
import type { ProviderConfig } from './contracts';
import type { ApiRetrievalResult } from './dense-retrieval';
import { MAX_API_VECTORS } from './dense-generation';
import { embeddingSpaceId } from './embedding-space';
import { denseHostFailure as fail, type DenseRequest } from './dense-host-contracts';

/** Called by the host inside its exact reserved result-validation job. No
 * disclosure or alternate source reader. */
export async function verifyDenseMachineResult(input: {
  operation: Extract<DenseRequest, { kind: 'search' }>;
  result: ApiRetrievalResult;
  signal: AbortSignal;
  abort: AbortController;
  engine: StandaloneEngine;
  store: AdvancedRetrievalStore;
  rootId: string;
  configNow: () => ProviderConfig;
  current: () => boolean;
}): Promise<() => boolean> {
  const { operation, result, signal, abort, engine, store, rootId, configNow, current } = input;
  const check = () => {
    if (!current()) fail('SOURCE_STALE');
  };
  check();
  const config = configNow(),
    spaceId = embeddingSpaceId(config, operation.space);
  const lease = await engine.captureDenseCorpus(operation.paths, MAX_API_VECTORS, abort.signal);
  check();
  if (
    !lease.current() ||
    lease.rootId !== rootId ||
    lease.lexicalGenerationId !== result.lexicalGenerationId
  )
    return fail('SOURCE_STALE');
  const snapshot = await store.snapshotApi(spaceId, lease.lexicalGenerationId, abort.signal);
  check();
  if (
    !snapshot ||
    snapshot.schemaVersion !== 2 ||
    snapshot.generationId !== result.indexGenerationId ||
    !lease.current() ||
    !store.isApiSnapshotCurrent(snapshot)
  )
    return fail('SOURCE_STALE');
  return () =>
    current() && !signal.aborted && lease.current() && store.isApiSnapshotCurrent(snapshot);
}
