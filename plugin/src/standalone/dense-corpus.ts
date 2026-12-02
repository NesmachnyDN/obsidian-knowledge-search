import {
  BOUNDS,
  StandaloneError,
  validateRequest,
  validPath,
  type EvidenceHit,
  type IndexGeneration,
  type SearchRequest,
} from './contracts';
import { verifySpan } from './evidence-verification';
import type { SelectedCorpus } from './engine-contracts';
import { metadataAnchor } from './metadata';
import type { SourceProvider } from './source';

type DenseCorpusPorts = Readonly<{
  provider: SourceProvider;
  scopeCurrent(): boolean;
  capture(): { generation: IndexGeneration | null; current(): boolean };
}>;

function validateCapture(paths: readonly string[], limit: number): void {
  if (!Array.isArray(paths)) throw new StandaloneError('INVALID_REQUEST');
  if (!paths.length || paths.length > BOUNDS.sources) throw new StandaloneError('INVALID_REQUEST');
  if (paths.some((path) => !validPath(path))) throw new StandaloneError('INVALID_REQUEST');
  if (new Set(paths).size !== paths.length) throw new StandaloneError('INVALID_REQUEST');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > BOUNDS.blocks)
    throw new StandaloneError('INVALID_REQUEST');
}

function collectEvidence(
  generation: IndexGeneration,
  selected: ReadonlySet<string>,
  limit: number,
): { documents: typeof generation.documents; evidence: EvidenceHit[] } {
  const documents = generation.documents.filter((document) => selected.has(document.sourceId));
  if (documents.length !== selected.size) throw new StandaloneError('INVALID_REQUEST');
  const evidence: EvidenceHit[] = [];
  for (const document of documents) {
    if (document.extractionStatus !== 'ok') throw new StandaloneError('EVIDENCE_INCOMPLETE');
    const before = evidence.length;
    for (const block of document.blocks) {
      if (block.kind === 'property' || block.kind === 'blank' || !block.originalText.trim())
        continue;
      if (evidence.length >= limit) throw new StandaloneError('INDEX_LIMIT');
      const rank = evidence.length + 1;
      evidence.push({
        sourceId: document.sourceId,
        sourceSha256: document.sha256,
        originalExcerpt: block.originalText,
        sourceLocators: [block.locator],
        rank,
        lexicalRank: rank,
        retrievalMode: 'lexical',
        indexGenerationId: generation.generationId,
        score: 0,
        headings: block.headings,
        wikiLinks: block.wikiLinks,
        properties: document.properties,
      });
    }
    if (evidence.length === before) throw new StandaloneError('EVIDENCE_INCOMPLETE');
  }
  return { documents, evidence };
}

/**
 * Capture a bounded dense-input lease from one already-admitted lexical generation.
 * The engine retains lifecycle, scope, and publication ownership; this module only
 * authenticates the selected original evidence before exposing it to the dense host.
 */
export async function captureDenseCorpus(
  ports: DenseCorpusPorts,
  paths: readonly string[],
  limit: number,
  signal: AbortSignal,
): Promise<SelectedCorpus> {
  validateCapture(paths, limit);
  const selected = new Set(paths);
  // Capture the engine snapshot only after validating and copying the selection.
  const { generation, current } = ports.capture();
  const check = (): void => {
    if (!current()) throw new StandaloneError(signal.aborted ? 'CANCELLED' : 'SOURCE_STALE');
  };
  check();
  // current() cannot succeed without a generation, but retain an explicit
  // narrowing guard for this independent lease constructor.
  if (!generation) throw new StandaloneError('SOURCE_STALE');
  const { documents, evidence } = collectEvidence(generation, selected, limit);
  try {
    const live = await ports.provider.list();
    check();
    if (
      live.length !== generation.documents.length ||
      live.some((path, index) => path !== generation.documents[index]?.sourceId)
    )
      throw new StandaloneError('SOURCE_STALE');
    for (const document of documents) {
      const bytes = await ports.provider.read(document.sourceId);
      check();
      for (const hit of evidence) if (hit.sourceId === document.sourceId) verifySpan(hit, bytes);
    }
  } catch (error) {
    if (!ports.scopeCurrent()) check();
    throw error;
  }
  const verify = async (hit: EvidenceHit): Promise<void> => {
    check();
    if (!selected.has(hit.sourceId) || hit.indexGenerationId !== generation.generationId)
      throw new StandaloneError('EVIDENCE_INCOMPLETE');
    try {
      const bytes = await ports.provider.read(hit.sourceId);
      check();
      verifySpan(hit, bytes);
      check();
    } catch (error) {
      if (!ports.scopeCurrent()) check();
      throw error;
    }
  };
  const metadataPaths = (
    request: SearchRequest,
    lexicalGenerationId: string,
    selectedPaths: readonly string[],
  ): readonly string[] => {
    check();
    validateRequest(request);
    if (
      !request.metadata ||
      lexicalGenerationId !== generation.generationId ||
      !Array.isArray(selectedPaths) ||
      selectedPaths.length !== selected.size ||
      new Set(selectedPaths).size !== selected.size ||
      selectedPaths.some((path) => !selected.has(path))
    )
      throw new StandaloneError('INVALID_REQUEST');
    // Use the authoritative parsed document, including frontmatter and fence
    // semantics; the selected body evidence alone cannot establish eligibility.
    const paths = documents
      .filter((document) => metadataAnchor(document, request.metadata, []))
      .map((document) => document.sourceId);
    check();
    return paths;
  };
  check();
  return {
    rootId: generation.rootId,
    lexicalGenerationId: generation.generationId,
    evidence: structuredClone(evidence),
    current,
    verify,
    metadataPaths,
  };
}
