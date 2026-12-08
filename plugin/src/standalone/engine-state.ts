import type { SourceVersion } from './contracts';
import { attachmentRoute } from './attachment-extraction';
import type { AttachmentCoverage, EngineState } from './engine-contracts';
import { segmentedAttachment, type SegmentedAttachmentSource } from './segmented-generation';

type ProjectedDocument = SourceVersion | SegmentedAttachmentSource;
type ProjectedGeneration = {
  generationId: string;
  documents: readonly ProjectedDocument[];
};
const emptyCoverage = () => ({
  ok: 0,
  partial: 0,
  empty: 0,
  failed: 0,
  unsupported: 0,
  unavailable: 0,
});

function projectAttachmentCoverage(
  documents: readonly ProjectedDocument[],
  unavailableAttachments: Iterable<string>,
  scopeRetired: boolean,
  attachmentAdmissionDeferred: boolean,
): AttachmentCoverage {
  const result: AttachmentCoverage = {
    pdf: emptyCoverage(),
    docx: emptyCoverage(),
    xlsx: emptyCoverage(),
    pptx: emptyCoverage(),
    archimate: emptyCoverage(),
    csv: emptyCoverage(),
    txt: emptyCoverage(),
    ocr: 'unavailable',
  };
  for (const doc of documents) {
    if (doc.sourceType !== 'markdown')
      result[doc.sourceType][attachmentAdmissionDeferred ? 'unavailable' : doc.extractionStatus]++;
  }
  if (!scopeRetired) {
    for (const path of unavailableAttachments) {
      const format = attachmentRoute(path)?.sourceType;
      if (!format) continue;
      result[format].unavailable++;
    }
  }
  return result;
}

/** Derive the public status snapshot after the engine has applied its lifecycle policy. */
export function projectEngineState(input: {
  status: EngineState['status'];
  error: string | null;
  maintenanceWarning: string | null;
  generation: ProjectedGeneration | null;
  busy: boolean;
  scopeRetired: boolean;
  unavailableAttachments?: Iterable<string>;
  attachmentAdmissionDeferred?: boolean;
}): EngineState {
  return {
    status: input.status,
    error: input.error,
    maintenanceWarning: input.maintenanceWarning,
    generationId: input.generation?.generationId ?? null,
    sources: input.generation?.documents.length ?? 0,
    records:
      input.generation?.documents.reduce(
        (n, d) =>
          n +
          (segmentedAttachment(d)
            ? d.blockCount
            : d.blocks.filter((b) => b.terms.length > 0).length),
        0,
      ) ?? 0,
    busy: input.busy,
    ...(input.unavailableAttachments
      ? {
          attachmentCoverage: projectAttachmentCoverage(
            input.generation?.documents ?? [],
            input.unavailableAttachments,
            input.scopeRetired,
            input.attachmentAdmissionDeferred === true,
          ),
        }
      : {}),
  };
}

export function loadedStatus(
  excluded: boolean,
  hasGeneration: boolean,
  error: string | null,
  loadError: string | null,
  recovered: boolean,
): EngineState['status'] {
  if (excluded) return 'initializing';
  if (!hasGeneration && error) return 'failed';
  if (loadError || recovered) return 'degraded';
  return hasGeneration ? 'ready' : 'initializing';
}
