export const SCHEMA = 'oks-04a-markdown-v1';
// Generation schema stays compatible; only the Markdown parser projection changes.
export const MARKDOWN_PROFILE = 'oks-04a-markdown-v2' as const;
export type MarkdownProfile = typeof SCHEMA | typeof MARKDOWN_PROFILE;
export const isMarkdownProfile = (value: unknown): value is MarkdownProfile =>
  value === SCHEMA || value === MARKDOWN_PROFILE;
export const PROTOCOL = 2;
export const SOURCE_FULL_AUDIT_INTERVAL_MS = 30_000;
export const BOUNDS = Object.freeze({
  // P1.5 measured envelope covers 3,610 scoped sources with >2x source-count headroom.
  // These are independently bounded admission limits, not a promise to retain
  // every byte of an arbitrarily large corpus in memory.  Format adapters keep
  // their own page/archive/XML/item limits below.
  fileBytes: 2 * 1024 * 1024,
  sources: 512,
  practicalSources: 8192,
  blocks: 32768,
  blocksPerSource: 4096,
  // Measured operational Markdown corpus: 87,769 physical lines.
  markdownBlocks: 262144,
  practicalBlocks: 4194304,
  practicalBlocksPerSource: 65536,
  inventoryDepth: 16,
  inventoryDirectoryEntries: 4096,
  inventoryEntries: 16384,
  propertiesPerSource: 128,
  wikiLinksPerSource: 256,
  wikiLinksPerBlock: 64,
  // JSON is authenticated and parsed only after this strict disk/read bound.
  // A generation may retain extracted evidence for the operational envelope,
  // while remaining well below the supervised 4 GiB worker ceiling.
  generationBytes: 256 * 1024 * 1024,
  practicalGenerationBytes: 2 * 1024 * 1024 * 1024,
  queryBytes: 512,
  limit: 50,
  predicates: 32,
  propertyBytes: 128,
  termsPerQuery: 64,
  indexedTermsPerBlock: 8192,
  listItems: 64,
});

export class StandaloneError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'StandaloneError';
  }
}

/** A current-original metadata proof, not a disclosure permission. */
export type PolicyMetadataState = 'absent' | 'external' | 'private' | 'invalid' | 'unresolved';
/** Typed frontmatter carried only with the current-original policy proof. It is
 * deliberately separate from the lexical index/document schema. */
export type PolicyRuleProperty = Readonly<{
  key: string;
  valueType: 'string' | 'number' | 'boolean' | 'date' | 'null' | 'list';
  value: string | number | boolean | null | readonly (string | number | boolean | null)[];
}>;
export type PolicyMetadataProof = Readonly<{
  sourceId: string;
  sha256: string;
  scopeId: string;
  state: PolicyMetadataState;
  /** Validated frontmatter only; never read from a cache or editor buffer. */
  properties: readonly PolicyRuleProperty[];
}>;
