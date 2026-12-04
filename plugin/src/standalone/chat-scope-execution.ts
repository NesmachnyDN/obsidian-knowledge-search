import {
  PROTOCOL,
  StandaloneError,
  hash,
  validateRequest,
  type EvidenceHit,
  type IndexGeneration,
  type OriginalRange,
  type SearchRequest,
  type SearchResponse,
} from './contracts';
import {
  freezeScope,
  parseScopeSelector,
  resolveScope,
  type ScopeSelector,
  type ScopeSource,
  type ScopedSearch,
} from './chat-scope';
import { containsLocator, verifyOriginalRange } from './selection-range';
import { verifySpan } from './evidence-verification';
import type { ChatScopeLease } from './engine-contracts';
import type { SourceProvider } from './source';

type ChatScopePorts = Readonly<{
  provider: SourceProvider;
  scopeCurrent(): boolean;
  capture(): { generation: IndexGeneration | null; currentAfterScope(): boolean };
  search(request: SearchRequest): Promise<SearchResponse>;
}>;

function validScopedResponse(
  response: SearchResponse,
  generationId: string,
  versions: ReadonlyMap<string, string>,
  range: OriginalRange | undefined,
): boolean {
  return !(
    response.status !== 'ok' ||
    response.executedMode !== 'lexical' ||
    response.indexGenerationId !== generationId ||
    response.hits.some(
      (hit) =>
        !versions.has(hit.sourceId) ||
        versions.get(hit.sourceId) !== hit.sourceSha256 ||
        (range &&
          (hit.sourceLocators.length !== 1 || !containsLocator(range, hit.sourceLocators[0]!))),
    )
  );
}

function scopeVerifier(
  ports: Pick<ChatScopePorts, 'provider' | 'scopeCurrent'>,
  generation: IndexGeneration,
  selector: ScopeSelector,
  sources: readonly ScopeSource[],
  range: OriginalRange | undefined,
  properties: Extract<ScopeSelector, { kind: 'properties' }> | undefined,
  signal: AbortSignal,
  check: () => void,
  retire: (reason: string) => never,
) {
  // A previously excluded source can enter a bulk selector after an edit.
  // Authenticate the complete bounded decision universe, not only returned IDs.
  const decisionDocs =
    selector.mode === 'vault-wide' || properties
      ? generation.documents
      : selector.kind === 'folder'
        ? generation.documents.filter((doc) => doc.sourceId.startsWith(selector.path + '/'))
        : sources.map((source) => ({ sourceId: source.sourceId, sha256: source.sourceSha256 }));
  const membership = async (): Promise<void> => {
    check();
    const live = await ports.provider.list();
    check();
    if (
      live.length !== generation.documents.length ||
      live.some((path, i) => path !== generation.documents[i]?.sourceId)
    )
      retire('SCOPE_CHANGED');
  };
  const verify = async (hits: readonly EvidenceHit[] = []): Promise<void> => {
    try {
      await membership();
      check();
      for (const doc of decisionDocs) {
        check();
        const bytes = await ports.provider.read(doc.sourceId);
        check();
        if (hash(bytes) !== doc.sha256) retire('SCOPE_CHANGED');
        if (range) verifyOriginalRange(range, bytes);
        for (const hit of hits) if (hit.sourceId === doc.sourceId) verifySpan(hit, bytes);
      }
      await membership();
      check();
    } catch (error) {
      const scopeLive = ports.scopeCurrent();
      if (signal.aborted) retire('CANCELLED');
      if (!scopeLive) retire('SCOPE_CHANGED');
      if (error instanceof StandaloneError && error.code === 'INVALID_REQUEST')
        retire('SCOPE_INVALID');
      retire('SCOPE_CHANGED');
    }
  };
  return verify;
}

/** A local lease over the engine's exact canonical generation, not a second
 * generation or retrieval owner. Scope membership and evidence are rechecked
 * against the same source provider before and after lexical retrieval. */
export async function captureChatScope(
  ports: ChatScopePorts,
  input: unknown,
  signal: AbortSignal,
): Promise<ChatScopeLease> {
  ports.scopeCurrent();
  const selector = parseScopeSelector(input);
  const captured = ports.capture();
  const gen = captured.generation;
  let retired = false,
    searching = false,
    verifying = false;
  const current = (): boolean => {
    if (!ports.scopeCurrent()) retired = true;
    if (!retired && !captured.currentAfterScope()) retired = true;
    return !retired;
  };
  const check = (): void => {
    if (!current()) throw new StandaloneError(signal.aborted ? 'CANCELLED' : 'SCOPE_CHANGED');
  };
  const retire = (reason: string): never => {
    retired = true;
    throw new StandaloneError(reason);
  };
  check();
  const { sources, coverage } = resolveScope(selector, gen!.documents);
  const snapshot = freezeScope({
    selector,
    rootId: gen!.rootId,
    generationId: gen!.generationId,
    sources,
    coverage,
  });
  const range =
    selector.mode === 'selected' && selector.kind === 'editor-selection'
      ? selector.range
      : undefined;
  const properties =
    selector.mode === 'selected' && selector.kind === 'properties' ? selector : undefined;
  const verify = scopeVerifier(
    ports,
    gen!,
    selector,
    sources,
    range,
    properties,
    signal,
    check,
    retire,
  );
  const versions = new Map(sources.map((source) => [source.sourceId, source.sourceSha256]));
  const search = async (input: ScopedSearch): Promise<SearchResponse> => {
    check();
    if (searching || verifying) throw new StandaloneError('BUSY');
    // Copy only the query parameters; the lease itself supplies every scope field.
    if (
      !input ||
      typeof input.query !== 'string' ||
      !input.query.trim() ||
      Object.keys(input).some((k) => !['requestId', 'query', 'limit', 'matchMode'].includes(k))
    )
      throw new StandaloneError('SCOPE_INVALID');
    const request: SearchRequest = {
      protocolVersion: PROTOCOL,
      requestId: input.requestId,
      query: input.query,
      requestedMode: 'lexical',
      limit: input.limit,
      matchMode: input.matchMode,
      scope: sources.map((s) => s.sourceId),
      ...(range ? { range } : {}),
      ...(properties ? { predicates: properties.predicates, metadata: properties.metadata } : {}),
    };
    validateRequest(request);
    searching = true;
    try {
      await verify();
      check();
      const response = await ports.search(request);
      check();
      if (!validScopedResponse(response, snapshot.generationId, versions, range))
        retire('SCOPE_CHANGED');
      await verify(response.hits);
      check();
      return structuredClone(response);
    } catch (error) {
      if (!ports.scopeCurrent()) retire(signal.aborted ? 'CANCELLED' : 'SCOPE_CHANGED');
      throw error;
    } finally {
      searching = false;
    }
  };
  try {
    await verify();
    check();
  } catch (error) {
    if (!ports.scopeCurrent()) retire(signal.aborted ? 'CANCELLED' : 'SCOPE_CHANGED');
    throw error;
  }
  return {
    snapshot,
    current,
    search,
    verify: async () => {
      check();
      if (searching || verifying) throw new StandaloneError('BUSY');
      verifying = true;
      try {
        await verify();
        check();
      } catch (error) {
        if (!ports.scopeCurrent()) retire(signal.aborted ? 'CANCELLED' : 'SCOPE_CHANGED');
        throw error;
      } finally {
        verifying = false;
      }
    },
  };
}
