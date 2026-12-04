import { StandaloneError, hash, type EvidenceHit, type LexicalLocator } from './contracts';
import {
  collectAttachmentCards,
  verifyAttachmentCard,
  type AttachmentCardRef,
  type AttachmentLinkResolver,
} from './attachment-cards';
import type { AttachmentAuthority } from './attachment-extraction';
import type { AttachmentPort } from './attachment-port';
import type {
  ActiveGeneration,
  GenerationReconciliationState,
} from './generation-reconciliation-state';
import type { HardSearchScope } from './hard-search-scope';
import { segmentedAttachment, type SegmentedGenerationStore } from './segmented-generation';
import type { SourceProvider } from './source';
import type { NativeParsedBlock } from './native-document';

type CapturedGeneration = ReturnType<GenerationReconciliationState['capture']>;
export type NavigationPorts = Readonly<{
  provider: SourceProvider;
  attachments?: AttachmentPort;
  resolveAttachmentLink?: AttachmentLinkResolver;
  segmentedStore(): SegmentedGenerationStore | null;
  hardScope: HardSearchScope | undefined;
  capture(): CapturedGeneration;
  current(captured: CapturedGeneration): boolean;
}>;

function matchedAttachment(gen: ActiveGeneration, hit: EvidenceHit) {
  const doc = gen.documents.find((value) => value.sourceId === hit.sourceId);
  if (
    !doc ||
    doc.sourceType === 'markdown' ||
    doc.sha256 !== hit.sourceSha256 ||
    doc.sourceType !== hit.sourceFormat ||
    doc.extractionStatus !== hit.attachmentStatus ||
    !['ok', 'partial'].includes(doc.extractionStatus)
  )
    throw new StandaloneError('NAVIGATION_REJECTED');
  return doc;
}

function requireMatchedBlock(
  block: NativeParsedBlock | undefined,
  locator: LexicalLocator,
  excerpt: string,
): void {
  if (
    !block ||
    locator.locatorKind === 'markdown' ||
    JSON.stringify(block.locator) !== JSON.stringify(locator) ||
    block.originalText !== excerpt
  )
    throw new StandaloneError('NAVIGATION_REJECTED');
}

/** Local Basic navigation only. Reauthenticate the pinned extracted block,
 * original bytes and compatible private cache before the host opens a file. */
export async function verifyAttachmentHit(
  ports: NavigationPorts,
  input: EvidenceHit,
): Promise<void> {
  const captured = ports.capture();
  const hit = structuredClone(input),
    gen = captured.generation;
  const current = () => ports.current(captured);
  const authority: AttachmentAuthority = {
    current,
    allows: (path) => current() && (!ports.hardScope || ports.hardScope.allows(path)),
  };
  const reject = (): never => {
    throw new StandaloneError('NAVIGATION_REJECTED');
  };
  if (
    !current() ||
    !gen ||
    !ports.attachments ||
    hit.indexGenerationId !== gen.generationId ||
    hit.sourceLocators.length !== 1 ||
    !authority.allows(hit.sourceId)
  )
    return reject();
  const doc = matchedAttachment(gen, hit);
  const loc = hit.sourceLocators[0]!,
    block = segmentedAttachment(doc)
      ? await ports.segmentedStore()?.readBlock(doc, loc.blockOrder)
      : doc.blocks[loc.blockOrder];
  requireMatchedBlock(block, loc, hit.originalExcerpt);
  const bytes = await ports.provider.read(doc.sourceId);
  if (!current() || hash(bytes) !== doc.sha256) return reject();
  await ports.attachments.verify(doc, bytes, authority);
  if (!current() || !authority.allows(doc.sourceId) || !current()) return reject();
}
export async function verifyRelatedCard(
  ports: NavigationPorts & { verifyAttachmentHit(hit: EvidenceHit): Promise<void> },
  hit: EvidenceHit,
  ref: AttachmentCardRef,
): Promise<EvidenceHit> {
  const captured = ports.capture();
  const gen = captured.generation;
  const current = () => ports.current(captured);
  const allowed = (path: string) => current() && (!ports.hardScope || ports.hardScope.allows(path));
  if (
    !current() ||
    !gen ||
    !ports.resolveAttachmentLink ||
    !hit.linkedCards?.some((card) => JSON.stringify(card) === JSON.stringify(ref))
  )
    throw new StandaloneError('NAVIGATION_REJECTED');
  await ports.verifyAttachmentHit(hit);
  const candidates =
    collectAttachmentCards(gen.documents, ports.resolveAttachmentLink, allowed, null).get(
      hit.sourceId,
    ) ?? [];
  if (
    !current() ||
    !candidates.some((candidate) => JSON.stringify(candidate.ref) === JSON.stringify(ref))
  )
    throw new StandaloneError('NAVIGATION_REJECTED');
  await verifyAttachmentCard(
    ports.provider,
    ref,
    hit.sourceId,
    ports.resolveAttachmentLink,
    current,
    allowed,
  );
  if (!current()) throw new StandaloneError('NAVIGATION_REJECTED');
  return {
    sourceId: ref.sourceId,
    sourceSha256: ref.sourceSha256,
    originalExcerpt: ref.originalExcerpt,
    sourceLocators: [structuredClone(ref.locator)],
    rank: 1,
    lexicalRank: 1,
    retrievalMode: 'lexical',
    indexGenerationId: gen.generationId,
    score: 0,
    headings: [],
    wikiLinks: [],
    properties: structuredClone(ref.properties),
  };
}
