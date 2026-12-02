import type { EvidenceHit, SearchRequest, SearchResponse } from './contracts';
import type { ScopeSnapshot, ScopedSearch } from './chat-scope';

export type AttachmentCoverage = Record<
  'pdf' | 'docx' | 'xlsx' | 'pptx' | 'archimate' | 'csv' | 'txt',
  Record<'ok' | 'partial' | 'empty' | 'failed' | 'unsupported' | 'unavailable', number>
> & { ocr: 'unavailable' };
export type EngineState = {
  status: 'initializing' | 'ready' | 'degraded' | 'failed' | 'unavailable';
  generationId: string | null;
  sources: number;
  records: number;
  error: string | null;
  maintenanceWarning: string | null;
  busy: boolean;
  attachmentCoverage?: AttachmentCoverage;
};
/** Internal, host-selected evidence lease; not a public search response. */
export type SelectedCorpus = {
  rootId: string;
  lexicalGenerationId: string;
  evidence: readonly EvidenceHit[];
  current(): boolean;
  verify(hit: EvidenceHit): Promise<void>;
  metadataPaths(
    request: SearchRequest,
    lexicalGenerationId: string,
    selectedPaths: readonly string[],
  ): readonly string[];
};
/** A host-local retrieval lease. It carries no generation/disclosure authority. */
export type ChatScopeLease = {
  snapshot: Readonly<ScopeSnapshot>;
  current(): boolean;
  verify(): Promise<void>;
  search(request: ScopedSearch): Promise<SearchResponse>;
};
