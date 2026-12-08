import {
  BOUNDS,
  StandaloneError,
  hash,
  validDocumentPath,
  validPath,
  type IndexGeneration,
} from './contracts';
import type { AttachmentAuthority } from './attachment-extraction';
import type { AttachmentPort } from './attachment-port';
import type { EngineState } from './engine-contracts';
import type { HardSearchScope } from './hard-search-scope';
import {
  type GenerationReconciliationState,
  type ReconciliationWork,
} from './generation-reconciliation-state';
import {
  ReconciliationInventory,
  attachmentCompatibility,
  auditExistingSources,
} from './reconciliation-inventory';
import { extractReconciliationTargets } from './reconciliation-extraction';
import { planReconciliationPublication } from './reconciliation-publication';
import type {
  MixedInput,
  SegmentedGeneration,
  SegmentedGenerationStore,
} from './segmented-generation';
import type { SourceProvider } from './source';
import type { GenerationStore } from './storage';
import type { MarkdownParser } from './worker';

type CandidatePorts = Readonly<{
  provider: SourceProvider;
  parser: MarkdownParser;
  attachments?: AttachmentPort;
  segmentedStore(): SegmentedGenerationStore | null;
  requireScope(): void;
  retired(revision: number): boolean;
  yieldJob(): Promise<void>;
}>;

export type ReconciliationExecutionPorts = CandidatePorts &
  Readonly<{
    store: GenerationStore;
    hardScope: HardSearchScope | undefined;
    scopeCurrent(): boolean;
    stopped(): boolean;
    paused(): boolean;
    pauseForUncertainPublication(): void;
    recordState(status: EngineState['status'], error: string | null): void;
    generationAllowed(generation: IndexGeneration): boolean;
    now(): number;
  }>;

type VerifiedCandidate = {
  draft: ReconciliationInventory;
  afterHints: string[];
};

/** Reauthenticate staged sources and the bounded decision universe. The final
 * scope/revision guard is deliberately in the caller, after this async handoff. */
async function verifyCandidate(
  ports: CandidatePorts,
  revision: number,
  draft: ReconciliationInventory,
  paths: readonly string[],
  beforeHints: string[],
  unchanged: number,
): Promise<VerifiedCandidate | null> {
  // Preserve the established physical cancellation/revocation checkpoints
  // for every unchanged source. Reads are concurrent, but lifecycle yields
  // remain source-count equivalent to the serial audit they replace.
  for (let i = 0; i < unchanged; i++) {
    await ports.yieldJob();
    ports.requireScope();
    if (ports.retired(revision)) return null;
  }
  if (ports.retired(revision)) return null;
  // Newly parsed/extracted bytes may have changed while their parser ran, so
  // authenticate those exact sources once more before publication. Reused
  // documents were authenticated by the target read (full audit) or by the
  // previous generation (incremental update); the global hint fence below
  // covers detectable drift in every participating source.
  for (const path of draft.reverify) {
    const doc = draft.previous(path);
    if (!doc) throw new StandaloneError('SOURCE_CHANGED');
    ports.requireScope();
    const bytes = await ports.provider.read(path);
    ports.requireScope();
    if (hash(bytes) !== doc.sha256) throw new StandaloneError('SOURCE_CHANGED');
    if (ports.retired(revision)) return null;
    await ports.yieldJob();
    ports.requireScope();
    if (ports.retired(revision)) return null;
  }
  ports.requireScope();
  const currentPaths = await ports.provider.list();
  ports.requireScope();
  requireSameCatalog(paths, currentPaths);
  const afterHints = await ports.provider.versionHints(currentPaths);
  ports.requireScope();
  if (beforeHints.some((hint, i) => hint !== afterHints[i]))
    throw new StandaloneError('SOURCE_CHANGED');
  // Preserve an explicit cooperative publication cut after the final catalog
  // fence. Cancellation/revocation can therefore retire authority before any
  // new generation becomes current, even when no source required reparsing.
  await ports.yieldJob();
  return { draft, afterHints };
}

function requireSameCatalog(expected: readonly string[], actual: readonly string[]): void {
  if (expected.length !== actual.length || expected.some((path, i) => path !== actual[i]))
    throw new StandaloneError('SOURCE_CHANGED');
}

type PreparedInventory = {
  draft: ReconciliationInventory;
  paths: readonly string[];
  beforeHints: string[];
};

async function prepareInventory(
  ports: CandidatePorts,
  state: GenerationReconciliationState,
  revision: number,
  authority: AttachmentAuthority,
  signal: AbortSignal | undefined,
  unavailable: Set<string>,
): Promise<PreparedInventory | null> {
  ports.requireScope();
  const paths = await ports.provider.list();
  ports.requireScope();
  if (ports.retired(revision)) return null;
  const beforeHints = await ports.provider.versionHints(paths);
  ports.requireScope();
  if (ports.retired(revision)) return null;
  const previous = state.generation?.documents ?? [];
  const compatible = await attachmentCompatibility(paths, ports.attachments, authority, signal);
  ports.requireScope();
  if (ports.retired(revision)) return null;
  const draft = new ReconciliationInventory(paths, previous, unavailable, compatible);
  return { draft, paths, beforeHints };
}

/** Full audits retain the existing cadence; recovery additionally authenticates
 * the native catalog once, before compatible retained projections regain admission.
 * Ordinary incremental jobs never byte-audit unrelated originals. */
async function auditCandidateSources(
  ports: CandidatePorts,
  state: GenerationReconciliationState,
  work: ReconciliationWork,
  draft: ReconciliationInventory,
  paths: readonly string[],
): Promise<Awaited<ReturnType<typeof auditExistingSources>> | undefined> {
  if (!state.generation) return undefined;
  const recovery = state.attachmentAdmissionDeferred && !draft.attachmentAdmissionDeferred;
  if (!work.full && !recovery) return undefined;
  return auditExistingSources(work.full ? paths : paths.filter((path) => !validPath(path)), draft, {
    provider: ports.provider,
    requireScope: ports.requireScope,
    retired: () => ports.retired(work.revision),
    attachmentsEnabled: !!ports.attachments,
  });
}

async function prepareCandidate(
  ports: CandidatePorts,
  state: GenerationReconciliationState,
  work: ReconciliationWork,
  run: AbortController | undefined,
  authority: AttachmentAuthority,
  active: () => boolean,
  unavailable: Set<string>,
): Promise<VerifiedCandidate | null> {
  const { revision, full, changes } = work;
  const prepared = await prepareInventory(
    ports,
    state,
    revision,
    authority,
    run?.signal,
    unavailable,
  );
  ports.requireScope();
  if (!prepared || ports.retired(revision)) return null;
  const { draft, paths, beforeHints } = prepared;
  const audit = await auditCandidateSources(ports, state, work, draft, paths);
  if (audit === null || ports.retired(revision)) return null;
  const targets = draft.targets(paths, full, changes, audit?.changed);
  // Sources parsed in this run need a second byte check before publication.
  // Reused authenticated versions were already byte-verified above; the
  // before/after version-hint fence detects ordinary concurrent drift, while
  // query-time verification and the periodic full audit preserve stale-hit
  // suppression without rereading the entire corpus for one-source updates.
  if (
    !(await extractReconciliationTargets(targets, draft, unavailable, run, authority, active, {
      provider: ports.provider,
      parser: ports.parser,
      attachments: ports.attachments,
      segmentedStore: ports.segmentedStore,
      requireScope: ports.requireScope,
      retired: () => ports.retired(revision),
      yieldJob: ports.yieldJob,
    }))
  )
    return null;
  ports.requireScope();
  if (ports.retired(revision)) return null;
  return verifyCandidate(ports, revision, draft, paths, beforeHints, audit?.unchanged ?? 0);
}

function publicationFence(
  ports: ReconciliationExecutionPorts,
  state: GenerationReconciliationState,
  revision: number,
): () => void {
  return () => {
    if (!ports.scopeCurrent() || ports.retired(revision)) throw new StandaloneError('CANCELLED');
    state.beginPublication();
  };
}

function publishGeneration(
  ports: ReconciliationExecutionPorts,
  state: GenerationReconciliationState,
  unavailable: Set<string>,
  attachmentAdmissionDeferred: boolean,
): (published: IndexGeneration | SegmentedGeneration) => void {
  return (published) => {
    if (!ports.scopeCurrent()) return;
    state.attachmentAdmissionDeferred = attachmentAdmissionDeferred;
    state.publish(published, unavailable);
    ports.recordState('degraded', 'COMMIT_FINALIZING');
  };
}

function recordOutcome(
  ports: ReconciliationExecutionPorts,
  state: GenerationReconciliationState,
  revision: number,
  unavailable: Set<string>,
  allowedDocuments: readonly MixedInput[],
): void {
  if (ports.paused()) ports.recordState('degraded', 'CANCEL_DEFERRED');
  else if (revision !== state.currentRevision) ports.recordState('degraded', 'RECONCILING');
  else if (unavailable.size || state.attachmentAdmissionDeferred)
    ports.recordState('degraded', 'ATTACHMENT_UNAVAILABLE');
  else if (
    allowedDocuments.some(
      (doc) =>
        doc.sourceType !== 'markdown' && ['failed', 'unsupported'].includes(doc.extractionStatus),
    )
  )
    ports.recordState('degraded', 'EVIDENCE_INCOMPLETE');
  else if (state.maintenanceWarning) ports.recordState('degraded', state.maintenanceWarning);
  else ports.recordState('ready', null);
}

function recordRunFailure(
  ports: ReconciliationExecutionPorts,
  state: GenerationReconciliationState,
  error: unknown,
): void {
  if (!ports.scopeCurrent()) return;
  if (standaloneErrorCode(error) === 'INDEX_PUBLICATION_UNCERTAIN') {
    state.publicationUncertain();
    ports.pauseForUncertainPublication();
  }
  ports.recordState(state.generation ? 'degraded' : 'failed', standaloneErrorCode(error));
}

export function standaloneErrorCode(error: unknown): string {
  return error instanceof StandaloneError ? error.code : 'IO_FAILURE';
}

/** One execution of the already-reserved engine job. State and publication
 * transitions remain with GenerationReconciliationState and the original stores;
 * this workflow neither schedules another job nor owns an independent slot. */
export async function executeReconciliation(
  ports: ReconciliationExecutionPorts,
  state: GenerationReconciliationState,
): Promise<void> {
  const work = state.takeWork();
  const { revision } = work;
  const run = state.beginAttachmentRun(!!ports.attachments);
  const active = () => ports.scopeCurrent() && !ports.retired(revision) && !run?.signal.aborted;
  const authority: AttachmentAuthority = {
    current: active,
    allows: (path) => active() && (!ports.hardScope || ports.hardScope.allows(path)),
  };
  const unavailable = new Set(state.unavailableAttachments);
  try {
    const prepared = await prepareCandidate(
      ports,
      state,
      work,
      run,
      authority,
      active,
      unavailable,
    );
    if (!prepared) return;
    // The final cooperative cut: no new await between this check and planning
    // or store admission. The store still owns the irreversible CURRENT fence.
    ports.requireScope();
    if (ports.retired(revision)) return;
    const { draft, afterHints } = prepared;
    const { next, allowedDocuments, candidateId } = planReconciliationPublication(
      ports.provider.rootId,
      draft,
      !!ports.segmentedStore(),
      ports.hardScope,
      ports.generationAllowed,
    );
    const onPublish = publishGeneration(
      ports,
      state,
      unavailable,
      draft.attachmentAdmissionDeferred,
    );
    const publish =
      state.recoveryNeedsPublication ||
      candidateId === null ||
      candidateId !== state.generation?.generationId;
    if (publish) {
      try {
        const segmented = ports.segmentedStore();
        const outcome = segmented
          ? await segmented.commit(
              allowedDocuments,
              publicationFence(ports, state, revision),
              onPublish,
            )
          : await ports.store.commit(next!, publicationFence(ports, state, revision), onPublish);
        ports.requireScope();
        state.retainOutcome(outcome.generation, unavailable);
        state.maintenanceWarning = outcome.maintenanceWarning;
      } finally {
        state.finishPublication();
      }
    }
    if (ports.stopped()) return;
    state.attachmentAdmissionDeferred = draft.attachmentAdmissionDeferred;
    state.unavailableAttachments = unavailable;
    state.versionHints = afterHints;
    state.verifiedAt = ports.now();
    recordOutcome(ports, state, revision, unavailable, allowedDocuments);
  } catch (error) {
    // An unknowable CURRENT cannot expose an old generation or permit writes.
    recordRunFailure(ports, state, error);
  } finally {
    state.finishAttachmentRun(run);
    // Requeue consumed obligations only for a newer live revision; keep the
    // existing pause/cancel and physical-drain ordering.
    if (
      ports.scopeCurrent() &&
      !ports.stopped() &&
      !ports.paused() &&
      revision !== state.currentRevision
    ) {
      state.requeueRetired(
        work,
        (path) => (ports.attachments ? validDocumentPath(path) : validPath(path)),
        BOUNDS.practicalSources,
      );
    }
  }
}
