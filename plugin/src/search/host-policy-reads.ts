import {
  constructPolicyHostState,
  type PolicyHostConfiguration,
  type PolicyHostRuntime,
} from '../ai/host-policy-input';
import type { GenerationPolicyHostState } from '../ai/generation-policy-host';
import type { ProcessingPolicyInput } from '../ai/generation-policy';
import {
  decideEffectivePolicy,
  validEffectivePolicyConfig,
  type EffectivePolicyConfig,
  type EffectivePolicyDecision,
} from '../ai/effective-policy';
import {
  decideNewMaterialMarking,
  type NewMaterialRuleConfig,
  type NewMaterialDecision,
} from '../ai/new-material-policy';
import type { NewMaterialTracker } from '../ai/new-material-tracker';
import type { BoundedVaultReader } from '../standalone/source';
import type { StandaloneEngine } from '../standalone/engine';
import { StandaloneError, type EvidenceHit } from '../standalone/contracts';
import { verifySpan } from '../standalone/evidence-verification';
import type { SearchController } from './controller';
import type { SearchSettings } from './settings';
import { legacySourceRouteAdmitted } from './legacy-advanced-routes';

export type HostPolicyInput = Pick<
  ProcessingPolicyInput<'generation' | 'reranking' | 'embedding'>,
  'role' | 'scopeId' | 'scopeSources' | 'sources'
>;

export type PolicyReadPort<T extends { path: string }> = Readonly<{
  reader(): Pick<BoundedVaultReader, 'rootId' | 'read' | 'matchesRootPath'> | undefined;
  engine(): Pick<StandaloneEngine, 'previewPolicyMetadata'> | undefined;
  activeFile(): unknown;
  fileAt(path: string): unknown;
  adapter(): unknown;
  isFile(value: unknown): value is T;
  isAdapter(value: unknown): value is { getBasePath(): string };
  unloaded(): boolean;
  settingsChanging(): boolean;
  settings(): Pick<SearchSettings, 'ai' | 'attachments' | 'effectivePolicy' | 'markingRules'>;
  pathAllowed(path: string): boolean;
  scopeId(): string | undefined;
  sourceRevision(): number;
  sourceCurrent(revision: number): boolean;
  beginPreview(): ReturnType<SearchController['beginLocalPolicyPreview']>;
  markingState(path: string, file: T): ReturnType<NewMaterialTracker<T>['state']>;
}>;

export function readHostPolicyState<T extends { path: string }>(
  input: HostPolicyInput,
  host: Pick<
    PolicyReadPort<T>,
    | 'settings'
    | 'reader'
    | 'unloaded'
    | 'settingsChanging'
    | 'scopeId'
    | 'sourceRevision'
    | 'adapter'
    | 'isAdapter'
    | 'pathAllowed'
  >,
): GenerationPolicyHostState | null {
  const preference = host.settings().ai[input.role];
  const reader = host.reader();
  const configuration: PolicyHostConfiguration = {
    preference,
    markingRules: () => host.settings().markingRules,
    effectivePolicy: () => host.settings().effectivePolicy,
  };
  const runtime: PolicyHostRuntime = {
    unloaded: host.unloaded(),
    settingsChanging: host.settingsChanging(),
    sourceRootId: reader?.rootId,
    currentScopeId: () => host.scopeId(),
    sourceAuthorityRevision: () => host.sourceRevision(),
    trustedFilesystem: () => {
      const adapter = host.adapter();
      return host.isAdapter(adapter) && !!reader?.matchesRootPath(adapter.getBasePath());
    },
    pathAllowed: (sourceId) => host.pathAllowed(sourceId),
  };
  return constructPolicyHostState(input, configuration, runtime);
}

export async function verifyHostAiEvidence<T extends { path: string }>(
  hit: EvidenceHit,
  host: Pick<
    PolicyReadPort<T>,
    'reader' | 'fileAt' | 'isFile' | 'unloaded' | 'settings' | 'pathAllowed'
  >,
): Promise<void> {
  if (host.unloaded() || host.settings().attachments?.enabled || !host.pathAllowed(hit.sourceId))
    throw new StandaloneError('SOURCE_REJECTED');
  const reader = host.reader(),
    file = host.fileAt(hit.sourceId);
  if (!reader || !host.isFile(file) || file.path !== hit.sourceId)
    throw new StandaloneError('SOURCE_REJECTED');
  verifySpan(hit, await reader.read(hit.sourceId));
  if (
    host.unloaded() ||
    host.reader() !== reader ||
    host.fileAt(hit.sourceId) !== file ||
    !host.pathAllowed(hit.sourceId)
  )
    throw new StandaloneError('SOURCE_CHANGED');
}
/** Explicit, read-only active-note preview, never an admission or a writer. */
export async function previewHostNewMaterial<T extends { path: string }>(
  config: NewMaterialRuleConfig,
  readHost: () => PolicyReadPort<T>,
): Promise<NewMaterialDecision> {
  // Revocable engine preview requires an independent host operation
  // authority; the legacy callback-only host cannot provide it (#78/#79).
  if (!legacySourceRouteAdmitted()) throw new StandaloneError('SOURCE_REJECTED');
  const host = readHost();
  const engine = host.engine(),
    reader = host.reader(),
    file = host.activeFile();
  if (!engine || !reader || !host.isFile(file) || host.unloaded() || host.settingsChanging())
    throw new StandaloneError('SOURCE_REJECTED');
  const path = file.path,
    revision = host.sourceRevision();
  if (host.settings().effectivePolicy) throw new StandaloneError('SOURCE_REJECTED');
  const lifecycle = host.markingState(path, file);
  const current = () =>
    !host.unloaded() &&
    !host.settingsChanging() &&
    host.engine() === engine &&
    host.reader() === reader &&
    host.sourceCurrent(revision) &&
    host.activeFile() === file &&
    file.path === path &&
    host.fileAt(path) === file &&
    host.markingState(path, file) === lifecycle;
  if (!current()) throw new StandaloneError('SOURCE_CHANGED');
  const proof = await engine.previewPolicyMetadata(path, current);
  if (!current()) throw new StandaloneError('SOURCE_CHANGED');
  return decideNewMaterialMarking(config, {
    sourceId: path,
    sha256: proof.sha256,
    rootId: reader.rootId,
    proof,
    lifecycle: { state: lifecycle, sourceId: path, sha256: proof.sha256, rootId: reader.rootId },
    provenance: null,
  });
}
/** Prospective local decision over one current original; no admission or lifecycle registration. */
export async function previewHostEffectivePolicy<T extends { path: string }>(
  config: EffectivePolicyConfig,
  host: PolicyReadPort<T>,
): Promise<EffectivePolicyDecision> {
  const engine = host.engine(),
    reader = host.reader(),
    file = host.activeFile(),
    adapter = host.adapter();
  if (
    !engine ||
    !reader ||
    !host.isFile(file) ||
    !host.isAdapter(adapter) ||
    host.unloaded() ||
    host.settingsChanging()
  )
    throw new StandaloneError('SOURCE_REJECTED');
  const path = file.path,
    root = adapter.getBasePath();
  if (
    !validEffectivePolicyConfig(config) ||
    !host.pathAllowed(path) ||
    host.scopeId() !== reader.rootId
  )
    throw new StandaloneError('SOURCE_REJECTED');
  const snapshot = structuredClone(config),
    operation = host.beginPreview();
  const current = () =>
    operation.current() &&
    !host.unloaded() &&
    !host.settingsChanging() &&
    host.engine() === engine &&
    host.reader() === reader &&
    host.adapter() === adapter &&
    adapter.getBasePath() === root &&
    reader.matchesRootPath(root) &&
    host.activeFile() === file &&
    file.path === path &&
    host.fileAt(path) === file &&
    host.pathAllowed(path) &&
    operation.current();
  try {
    if (!current()) throw new StandaloneError('SOURCE_CHANGED');
    const proof = await engine.previewPolicyMetadata(path, current, true, operation.signal);
    if (!current()) throw new StandaloneError('SOURCE_CHANGED');
    return decideEffectivePolicy(snapshot, {
      sourceId: path,
      sha256: proof.sha256,
      rootId: reader.rootId,
      proof,
      origin: null,
    });
  } finally {
    operation.release();
  }
}
