import { StandaloneError, hash, validPath } from './contracts';
import type { AttachmentPort } from './attachment-port';
import type { AttachmentAuthority } from './attachment-extraction';
import type { MarkdownParser } from './worker';
import type { SourceProvider } from './source';
import type { MixedInput, SegmentedGenerationStore } from './segmented-generation';
import { ReconciliationInventory, reusableProjection } from './reconciliation-inventory';

type ExtractionPorts = {
  provider: SourceProvider;
  parser: MarkdownParser;
  attachments?: AttachmentPort;
  segmentedStore: () => SegmentedGenerationStore | null;
  requireScope: () => void;
  retired: () => boolean;
  yieldJob: () => Promise<void>;
};

function requireExactAttachment(
  doc: MixedInput,
  path: string,
  bytes: Uint8Array,
  rootId: string,
): void {
  if (doc.sourceId !== path || doc.sha256 !== hash(bytes) || doc.scopeId !== rootId)
    throw new StandaloneError('EVIDENCE_INCOMPLETE');
}

function reuseCurrentProjection(previous: MixedInput | undefined, bytes: Uint8Array): boolean {
  return !!previous && reusableProjection(previous, hash(bytes));
}

function rejectUnreadableOriginal(
  error: unknown,
  path: string,
  attachments?: AttachmentPort,
): void {
  if (!attachments || validPath(path)) throw error;
}

/** Populate only the run-local candidate. The engine retains the physical run,
 * reconciliation revision, scope, cancellation and all publication fences.
 */
export async function extractReconciliationTargets(
  targets: readonly string[],
  draft: ReconciliationInventory,
  unavailable: Set<string>,
  run: AbortController | undefined,
  authority: AttachmentAuthority,
  active: () => boolean,
  ports: ExtractionPorts,
): Promise<boolean> {
  for (const path of targets) {
    if (ports.retired()) return false;
    const previous = draft.previous(path);
    ports.requireScope();
    let bytes: Uint8Array;
    try {
      bytes = await ports.provider.read(path);
    } catch (error) {
      ports.requireScope();
      if (!active()) return false;
      rejectUnreadableOriginal(error, path, ports.attachments);
      draft.dropUnreadable(path, previous);
      continue;
    }
    ports.requireScope();
    if (reuseCurrentProjection(previous, bytes)) {
      await ports.yieldJob();
      ports.requireScope();
      continue; // Full audit reuses unchanged, already authenticated documents.
    }
    draft.removePreviousBlocks(previous);
    let doc: MixedInput;
    if (validPath(path)) doc = await ports.parser.parse(path, bytes, ports.provider.rootId);
    else {
      if (!ports.attachments || !run) throw new StandaloneError('CAPABILITY_UNAVAILABLE');
      if (!active()) return false;
      try {
        doc = await ports.attachments.parse(path, bytes, authority, run.signal);
      } catch {
        ports.requireScope();
        if (!active()) return false;
        draft.markUnavailable(path);
        continue;
      }
      if (!active()) return false;
      requireExactAttachment(doc, path, bytes, ports.provider.rootId);
      const store = ports.segmentedStore();
      if (store) doc = await store.stageAttachment(doc);
    }
    unavailable.delete(path);
    ports.requireScope();
    draft.stage(path, doc, !!ports.attachments);
    await ports.yieldJob(); // bounded per-source cooperative scheduling
    ports.requireScope();
  }
  return true;
}
