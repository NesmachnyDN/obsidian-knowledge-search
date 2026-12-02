import { BOUNDS, StandaloneError, isRecord, validPath, isDigest, validProperty } from './contracts';
import { isMarkdownProfile } from './shared';

/** Validate the Markdown portion of a mixed manifest without reading attachment shards. */
export function segmentedMarkdownBlockCount(d: unknown, rootId: string): number {
  if (
    !isRecord(d) ||
    d.sourceType !== 'markdown' ||
    !isMarkdownProfile(d.profileId) ||
    !validPath(d.sourceId) ||
    d.scopeId !== rootId ||
    !isDigest(d.sha256) ||
    !Array.isArray(d.blocks) ||
    d.blocks.length > BOUNDS.blocksPerSource ||
    !Array.isArray(d.properties) ||
    !d.properties.every((p) => validProperty(p))
  )
    throw new StandaloneError('INDEX_INCOMPATIBLE');
  return d.blocks.length;
}
