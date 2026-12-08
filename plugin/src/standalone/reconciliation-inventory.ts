/** A run-local derivative candidate, never the active generation or a publication authority. */
import { BOUNDS, StandaloneError, hash, validPath, type SourceVersion } from './contracts';
import { MARKDOWN_PROFILE } from './shared';
import { mixedBlockCount, type MixedInput } from './segmented-format';
import type { SourceProvider } from './source';
import type { AttachmentCompatibility, AttachmentPort } from './attachment-port';
import type { AttachmentAuthority } from './attachment-extraction';

export function currentProjection(
  document: Pick<SourceVersion, 'sourceType' | 'profileId'> | undefined,
): boolean {
  return (
    !!document && (document.sourceType !== 'markdown' || document.profileId === MARKDOWN_PROFILE)
  );
}
/** Null means admission is unknown, not that any stored identity is compatible.
 * Retention and search eligibility are separate in this case. */
export async function attachmentCompatibility(
  paths: readonly string[],
  port: AttachmentPort | undefined,
  authority: AttachmentAuthority,
  signal: AbortSignal | undefined,
): Promise<AttachmentCompatibility | null> {
  if (port && signal && paths.some((path) => !validPath(path))) {
    try {
      return await port.projectionCompatibility(authority, signal);
    } catch {
      return null;
    }
  }
  return () => false;
}

export class ReconciliationInventory {
  private readonly prior: Map<string, MixedInput>;
  private blocks: number;
  readonly reverify = new Set<string>();

  constructor(
    paths: readonly string[],
    previous: readonly MixedInput[],
    private readonly unavailable: Set<string>,
    private readonly compatibleAttachment: AttachmentCompatibility | null = () => false,
  ) {
    const live = new Set(paths);
    this.prior = new Map(previous.map((doc) => [doc.sourceId, doc]));
    for (const path of this.prior.keys()) if (!live.has(path)) this.prior.delete(path);
    for (const path of unavailable) if (!live.has(path)) unavailable.delete(path);
    this.blocks = [...this.prior.values()].reduce((count, doc) => count + mixedBlockCount(doc), 0);
  }

  get attachmentAdmissionDeferred(): boolean {
    return this.compatibleAttachment === null;
  }

  previous(path: string): MixedInput | undefined {
    return this.prior.get(path);
  }

  private retainableProjection(document: MixedInput | undefined): boolean {
    return (
      !!document &&
      currentProjection(document) &&
      (document.sourceType === 'markdown' ||
        this.attachmentAdmissionDeferred ||
        this.compatibleAttachment?.(document) === true)
    );
  }

  reusable(document: MixedInput | undefined, digest: string | null): boolean {
    if (
      !this.attachmentAdmissionDeferred &&
      document?.sourceType !== 'markdown' &&
      document?.extractionStatus === 'failed' &&
      document.diagnostics.includes('ADVANCED_RESOURCE_REFUSED')
    )
      return false; // Let the existing authenticated cache enforce its persisted retry window.
    return document?.sha256 === digest && this.retainableProjection(document);
  }

  removePreviousBlocks(previous: MixedInput | undefined): void {
    if (previous) this.blocks -= mixedBlockCount(previous);
  }

  markUnavailable(path: string): void {
    this.prior.delete(path);
    this.unavailable.add(path);
  }

  dropUnreadable(path: string, previous: MixedInput | undefined): void {
    this.removePreviousBlocks(previous);
    this.markUnavailable(path);
  }

  stage(path: string, doc: MixedInput, attachmentsEnabled: boolean): void {
    this.blocks += mixedBlockCount(doc);
    if (this.blocks > (attachmentsEnabled ? BOUNDS.practicalBlocks : BOUNDS.markdownBlocks))
      throw new StandaloneError('INDEX_LIMIT');
    this.prior.set(path, doc);
    this.reverify.add(path);
  }

  targets(
    paths: readonly string[],
    full: boolean,
    changes: ReadonlySet<string>,
    audited?: ReadonlySet<string>,
  ): readonly string[] {
    return full
      ? audited
        ? [...audited]
        : paths
      : paths.filter((path) =>
          // Incremental audits cover the native catalog only during admission recovery.
          audited && !validPath(path)
            ? audited.has(path)
            : changes.has(path) || !this.retainableProjection(this.prior.get(path)),
        );
  }

  documents(): MixedInput[] {
    return [...this.prior.values()];
  }
}

type AuditPorts = {
  provider: SourceProvider;
  requireScope: () => void;
  retired: () => boolean;
  attachmentsEnabled: boolean;
};

/** Bounded full-content comparison, preserving scope cuts and per-source results.
 * The engine still owns parse/extraction, cooperative yields and final publication.
 */
export async function auditExistingSources(
  paths: readonly string[],
  draft: ReconciliationInventory,
  ports: AuditPorts,
): Promise<{ changed: Set<string>; unchanged: number } | null> {
  const changed = new Set<string>();
  let unchanged = 0;
  const auditConcurrency = 4;
  for (let offset = 0; offset < paths.length; offset += auditConcurrency) {
    ports.requireScope();
    const batch = paths.slice(offset, offset + auditConcurrency);
    const observed = await Promise.all(
      batch.map(async (path) => {
        ports.requireScope();
        const previous = draft.previous(path);
        try {
          const bytes = await ports.provider.read(path);
          return {
            path,
            previous,
            digest: hash(bytes),
            error: null as unknown,
          };
        } catch (error) {
          return { path, previous, digest: null, error };
        }
      }),
    );
    ports.requireScope();
    if (ports.retired()) return null;
    for (const item of observed) {
      if (item.error) {
        if (!ports.attachmentsEnabled || validPath(item.path)) throw item.error;
        draft.dropUnreadable(item.path, item.previous);
        continue;
      }
      if (!draft.reusable(item.previous, item.digest)) changed.add(item.path);
      else unchanged++;
    }
    ports.requireScope();
    if (ports.retired()) return null;
  }
  return { changed, unchanged };
}
