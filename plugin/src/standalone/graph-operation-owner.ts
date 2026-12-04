import {
  StandaloneError,
  generationId,
  markdownGeneration,
  type IndexGeneration,
} from './contracts';
import { parseScopeSelector, type ScopeSelector } from './chat-scope';
import { validateGraphMapping, type GraphMapping } from './graph-mapping';
import type { GraphProjection } from './graph-projection';
import {
  authenticateGraphCatalog,
  buildAuthenticatedGraph,
  scopeGraph,
  type GraphScopeLease,
  type ScopedGraphSnapshot,
} from './graph-lifecycle';
import type { GraphDeadline } from './graph-retrieval';
import { liveRevocationSignal } from './hard-search-scope';
import type { SourceProvider } from './source';
import type { MarkdownParser } from './worker';
import type { ActiveGeneration } from './generation-reconciliation-state';

type GraphPorts = Readonly<{
  provider: SourceProvider;
  parser: MarkdownParser;
  getYieldJob(): () => Promise<void>;
  scopeCurrent(): boolean;
  scopeSealCurrent(): boolean;
  generation(): ActiveGeneration | null;
  attachmentMode(): boolean;
  stopped(): boolean;
  paused(): boolean;
  ready(): boolean;
  publicationUncertain(): boolean;
  localReadBusy(): boolean;
  reserveLocalRead(physical: Promise<unknown>): void;
  hintsCurrent(hints: readonly string[]): boolean;
  markVerified(): void;
  reconcile(): void;
}>;

/** Owns only the disposable graph mapping, revision and projection.
 * The engine retains the source, generation and physical reader authorities. */
export class GraphOperationOwner {
  private mapping: GraphMapping | null = null;
  private revision = 0;
  private cache: GraphProjection | null = null;
  constructor(private readonly ports: GraphPorts) {}
  retire(): void {
    this.revision++;
    this.cache = null;
  }
  configureGraph(input: unknown): void {
    this.ports.scopeCurrent();
    if (this.ports.stopped()) throw new StandaloneError('LIFECYCLE_INVALID');
    this.retire();
    this.mapping = null;
    if (input === null) return;
    const mapping = validateGraphMapping(input);
    if ('code' in mapping) throw new StandaloneError(mapping.code);
    this.mapping = mapping;
  }
  captureGraphScope(input: unknown, signal: AbortSignal): GraphScopeLease {
    return this.captureGraphOperation(input, signal, async (snapshot) => snapshot);
  }
  captureGraphOperation<T>(
    input: unknown,
    signal: AbortSignal,
    consume: (
      snapshot: ScopedGraphSnapshot,
      gen: IndexGeneration,
      mapping: GraphMapping,
      check: () => void,
    ) => Promise<T>,
    deadline?: GraphDeadline,
  ): Readonly<{ current(): boolean; read(): Promise<T> }> {
    const scopeLive = this.ports.scopeCurrent();
    const selector = parseScopeSelector(input);
    if (selector.mode === 'selected' && selector.kind === 'editor-selection')
      throw new StandaloneError('GRAPH_SCOPE_UNSUPPORTED');
    const gen = this.ports.generation(),
      mapping = this.mapping,
      revision = this.revision;
    if (!mapping) throw new StandaloneError('GRAPH_DISABLED');
    if (
      !scopeLive ||
      this.ports.attachmentMode() ||
      !gen ||
      !markdownGeneration(gen) ||
      !this.ports.ready() ||
      this.ports.publicationUncertain()
    )
      throw new StandaloneError('GRAPH_UNAVAILABLE');
    let retired = false;
    const matches = () =>
      this.revision === revision &&
      this.ports.generation() === gen &&
      this.mapping === mapping &&
      this.ports.ready();
    const current = (): boolean => {
      if (!this.ports.scopeCurrent()) retired = true;
      if (!retired && (signal.aborted || !matches() || this.ports.publicationUncertain()))
        retired = true;
      return !retired;
    };
    const check = (): void => {
      // Observe owner retirement even if a deadline or a local lease has expired.
      if (!this.ports.scopeCurrent())
        throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
      deadline?.check();
      if (!current())
        throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
    };
    check();
    const read = async (): Promise<T> => {
      check();
      if (this.ports.localReadBusy()) throw new StandaloneError('GRAPH_BUSY');
      // check() may execute a host/store callback, including on its last
      // observation. Recheck local lifecycle after it and claim without a port.
      if (!this.ports.scopeSealCurrent() || !liveRevocationSignal(signal) || !matches())
        throw new StandaloneError(
          liveRevocationSignal(signal) ? 'GRAPH_SOURCE_STALE' : 'GRAPH_CANCELLED',
        );
      // Reserve synchronously before starting any asynchronous source read.
      const physical = Promise.resolve().then(async () => {
        try {
          check();
          const cached = this.cache;
          let graph: GraphProjection, hints: string[];
          if (cached) {
            hints = await authenticateGraphCatalog(
              gen,
              this.ports.provider,
              this.ports.parser,
              false,
              check,
              this.ports.getYieldJob(),
            );
            graph = cached;
          } else {
            ({ graph, hints } = await buildAuthenticatedGraph(
              gen,
              mapping,
              this.ports.provider,
              this.ports.parser,
              () => {
                check();
                return true;
              },
              check,
              this.ports.getYieldJob(),
            ));
          }
          check();
          const snapshot = this.projectVerified(gen, mapping, selector, graph, hints, check);
          const result = await consume(snapshot, gen, mapping, check);
          check();
          this.cache = graph;
          return result;
        } catch (error) {
          const scopeLive = this.ports.scopeCurrent();
          retired = true;
          this.onReadFailure(error, scopeLive, signal, revision);
          throw error;
        }
      });
      this.ports.reserveLocalRead(physical);
      try {
        const result = await (deadline ? deadline.wait(physical) : physical);
        check();
        return result;
      } catch (error) {
        if (!this.ports.scopeCurrent())
          throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
        throw error;
      }
    };
    return Object.freeze({ current, read });
  }

  private onReadFailure(
    error: unknown,
    scopeLive: boolean,
    signal: AbortSignal,
    revision: number,
  ): void {
    if (!scopeLive)
      throw new StandaloneError(signal.aborted ? 'GRAPH_CANCELLED' : 'GRAPH_SOURCE_STALE');
    if (this.revision !== revision) return;
    this.retire();
    if (
      error instanceof StandaloneError &&
      error.code === 'GRAPH_SOURCE_STALE' &&
      !signal.aborted &&
      !this.ports.stopped() &&
      !this.ports.paused()
    )
      this.ports.reconcile();
  }
  private projectVerified(
    gen: IndexGeneration,
    mapping: GraphMapping,
    selector: ScopeSelector,
    graph: GraphProjection,
    hints: string[],
    check: () => void,
  ): ScopedGraphSnapshot {
    // Graph reuse must never trust a mutated in-memory parsed record.
    if (
      graph.lexicalGenerationId !== gen.generationId ||
      generationId(gen.rootId, gen.documents) !== gen.generationId
    )
      throw new StandaloneError('GRAPH_INDEX_UNAUTHENTICATED');
    // A full guarded graph content audit is stronger than the ordinary periodic
    // source-hint check, but never reuse it across different filesystem hints,
    // generations or a pending lifecycle transition.
    if (!this.ports.hintsCurrent(hints)) throw new StandaloneError('GRAPH_SOURCE_STALE');
    check();
    this.ports.markVerified();
    const snapshot = scopeGraph(gen, mapping, graph, selector);
    check();
    return snapshot;
  }
}
