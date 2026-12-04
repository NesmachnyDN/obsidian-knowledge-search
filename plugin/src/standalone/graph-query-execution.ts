import { StandaloneError, PROTOCOL, generationId, type SearchResponse } from './contracts';
import { parseGraphQuery } from './graph-expansion';
import {
  graphDeadline,
  materializeGraph,
  verifyRetainedGraph,
  type LocalGraphLease,
  type LocalGraphResult,
} from './graph-retrieval';
import { authenticateGraphCatalog } from './graph-lifecycle';
import type { GraphOperationOwner } from './graph-operation-owner';
import type { SourceProvider } from './source';
import type { MarkdownParser } from './worker';

type LocalGraphPorts = Readonly<{
  graph: Pick<GraphOperationOwner, 'captureGraphOperation'>;
  scopeCurrent(): boolean;
  search(input: unknown): Promise<SearchResponse>;
  provider: SourceProvider;
  parser: MarkdownParser;
  getYieldJob(): () => Promise<void>;
}>;

/** Graph query and retained-result verification use the same graph operation
 * lease and canonical lexical evidence, not an independent search pipeline. */
export function captureLocalGraphQuery(
  ports: LocalGraphPorts,
  input: unknown,
  signal: AbortSignal,
): LocalGraphLease {
  ports.scopeCurrent();
  const query = parseGraphQuery(input),
    deadline = graphDeadline(signal);
  const lease = ports.graph.captureGraphOperation(
    query.scope,
    signal,
    async (snapshot, gen, mapping, check) => {
      const properties =
        query.scope.mode === 'selected' && query.scope.kind === 'properties'
          ? query.scope
          : undefined;
      const lexical = await ports.search({
        protocolVersion: PROTOCOL,
        requestId: query.requestId,
        query: query.query,
        requestedMode: 'lexical',
        limit: query.limit,
        matchMode: query.matchMode,
        scope: snapshot.scope.sources.map((s) => s.sourceId),
        ...(properties
          ? {
              predicates: properties.predicates,
              metadata: properties.metadata,
            }
          : {}),
      });
      check();
      if (
        lexical.status !== 'ok' ||
        lexical.executedMode !== 'lexical' ||
        lexical.indexGenerationId !== gen.generationId
      )
        throw new StandaloneError('GRAPH_SOURCE_STALE');
      const result = await materializeGraph(
        gen,
        snapshot,
        mapping,
        query,
        lexical.hits,
        ports.provider,
        check,
      );
      check();
      await authenticateGraphCatalog(
        gen,
        ports.provider,
        ports.parser,
        false,
        check,
        ports.getYieldJob(),
      );
      check();
      if (generationId(gen.rootId, gen.documents) !== gen.generationId)
        throw new StandaloneError('GRAPH_INDEX_UNAUTHENTICATED');
      return result;
    },
    deadline,
  );
  let result: LocalGraphResult | undefined,
    started = false,
    retired = false;
  const current = () => lease.current() && !retired;
  const read = async (): Promise<LocalGraphResult> => {
    if (!current() || started) throw new StandaloneError('GRAPH_SOURCE_STALE');
    started = true;
    try {
      const value = await lease.read();
      if (!current()) throw new StandaloneError('GRAPH_SOURCE_STALE');
      result = value;
      return value;
    } catch (error) {
      retired = true;
      if (!ports.scopeCurrent())
        throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
      throw error;
    }
  };
  const verify = async (): Promise<void> => {
    if (!current() || !result) throw new StandaloneError('GRAPH_SOURCE_STALE');
    const retained = result;
    try {
      const fresh = ports.graph.captureGraphOperation(
        query.scope,
        signal,
        async (snapshot, gen, _mapping, check) => {
          check();
          if (!current()) throw new StandaloneError('GRAPH_SOURCE_STALE');
          verifyRetainedGraph(gen, snapshot, retained);
          check();
        },
        graphDeadline(signal),
      );
      await fresh.read();
      if (!current()) throw new StandaloneError('GRAPH_SOURCE_STALE');
    } catch (error) {
      retired = true;
      if (!ports.scopeCurrent())
        throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
      throw error;
    }
  };
  return Object.freeze({ current, read, verify });
}
