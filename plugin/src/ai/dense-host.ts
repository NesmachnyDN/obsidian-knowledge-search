/** Internal host-owned API dense operation/consent boundary (D6).
 * No persistent consent, provider calls at startup, or public machine API. */
import { randomUUID } from 'node:crypto';
import { canonical } from '../advanced/protocol';
import { AdvancedRetrievalStore } from '../advanced/retrieval-storage';
import { trustedVaultRoot } from '../advanced/source';
import type { SelectedCorpus, StandaloneEngine } from '../standalone/engine';
import type { ProviderConfig } from './contracts';
import { configDigest } from './disclosure';
import { MAX_API_VECTORS } from './dense-generation';
import { ApiDenseIndexManager, type DenseIndexResult } from './dense-index-manager';
import { ApiDenseSearch, type ApiRetrievalResult } from './dense-retrieval';
import { pilotConfig } from './loopback-json';
import type { ProcessingPolicyInput } from './generation-policy';
import type { EmbeddingPolicyScope } from './embedding-policy';
import { DensePolicyAttemptOwner, type PolicyAttempt } from './dense-policy-attempt';
import {
  denseHostFailure as fail,
  type DenseRequest,
  type DensePreview,
  type MachineFence,
  type Classification,
  type HostPort,
  type DensePolicyPort,
} from './dense-host-contracts';
import { prepareDenseRequest, projectDensePreview } from './dense-host-preview';
import { verifyDenseMachineResult } from './dense-result-verification';
import { createDenseConsent, dispatchConfirmedDense } from './dense-confirmation';

export type {
  DenseRequest,
  DensePreview,
  MachineFence,
  DensePolicyPort,
} from './dense-host-contracts';

type Binding = {
  preview: DensePreview;
  lease: SelectedCorpus;
  abort: AbortController;
  current(): boolean;
  policy?: PolicyAttempt;
};
type Preparation = Readonly<{
  operation: DenseRequest;
  config: ProviderConfig;
  abort: AbortController;
  expiresUnixMs: number;
  current: () => boolean;
  policyAttempt?: PolicyAttempt;
}>;
type DenseRetirement = { store?: AdvancedRetrievalStore; abort?: AbortController };
export class ApiDenseHost {
  private revision = 0;
  private disposed = false;
  private active?: Promise<unknown>;
  private abort?: AbortController;
  private prepared?: Binding;
  // Source-event retry reuses the same immutable path array supplied by the
  // caller's ledger. Keep the original store/abort even if a late operation
  // settled or the host detached its store. Weak keys do not extend lifetimes.
  private readonly sourceRetirements = new WeakMap<readonly string[], DenseRetirement>();
  private sharedRetirement?: DenseRetirement;
  private store?: AdvancedRetrievalStore;
  private indexer?: ApiDenseIndexManager;
  private searcher?: ApiDenseSearch;
  constructor(
    private readonly engine: StandaloneEngine,
    private readonly rootPath: string,
    private readonly rootId: string,
    private readonly pluginId: string,
    private readonly port: HostPort,
    private readonly now = Date.now,
    private readonly policyPort?: DensePolicyPort,
  ) {
    this.policyOwner = new DensePolicyAttemptOwner(
      policyPort,
      () => this.policySelected(),
      () => this.invalidate(),
    );
  }
  private readonly policyOwner: DensePolicyAttemptOwner;
  policySelected(): boolean {
    return !!this.policyPort?.selected();
  }
  resolvedPolicyScope(input: ProcessingPolicyInput<'embedding'>): EmbeddingPolicyScope | null {
    return this.policyOwner.resolvedPolicyScope(input);
  }
  isPreviewCurrent(preview: DensePreview): boolean {
    const pending = this.prepared;
    if (!pending || canonical(preview) !== canonical(pending.preview)) return false;
    if (pending.current()) return true;
    this.invalidate();
    return false;
  }
  isPolicyOperationCurrent(): boolean {
    return this.policyOwner.isPolicyOperationCurrent();
  }
  isResultCurrent(result: DenseIndexResult | ApiRetrievalResult): boolean {
    return this.policyOwner.isResultCurrent(result);
  }

  invalidate(path?: string): void {
    this.invalidateSources(path === undefined ? [] : [path]);
  }
  invalidateSources(paths: readonly string[]): void {
    ++this.revision;
    this.prepared = undefined;
    this.policyOwner.retireCurrent();
    // Both sides of a rename are revoked before an abort listener can run.
    // Try every path before aborting the pinned operation. The enclosing
    // source transaction retains this batch on failure; revocation is idempotent.
    const owner = paths.length
      ? (this.sourceRetirements.get(paths) ?? { store: this.store, abort: this.abort })
      : (this.sharedRetirement ?? { store: this.store, abort: this.abort });
    if (paths.length) this.sourceRetirements.set(paths, owner);
    else this.sharedRetirement = owner;
    const { store, abort } = owner;
    let failed = false,
      fault: unknown;
    for (const path of paths) {
      try {
        store?.revoke(path);
      } catch (error) {
        if (!failed) fault = error;
        failed = true;
      }
    }
    try {
      abort?.abort();
    } catch (error) {
      if (!failed) fault = error;
      failed = true;
    }
    if (failed) throw fault;
    if (paths.length) this.sourceRetirements.delete(paths);
    else this.sharedRetirement = undefined;
  }
  async close(): Promise<void> {
    this.disposed = true;
    try {
      this.invalidate();
    } finally {
      // Even if physical abort threw, wait for the bounded operation to
      // settle. The rejected close still denies ownership transfer.
      await this.active?.catch(() => {});
      if (this.policyOwner.busy) await this.policyPort?.gate.drain();
      this.store = undefined;
      this.indexer = undefined;
      this.searcher = undefined;
    }
  }
  private config(): ProviderConfig {
    if (this.disposed || !this.port.enabled()) return fail('DISABLED');
    const config = this.port.config();
    if (config.state === 'disabled') return fail('DISABLED');
    if (config.state !== 'configured') return fail('CONFIG_INVALID');
    return pilotConfig(config);
  }
  async prepare(input: DenseRequest, fence?: MachineFence): Promise<DensePreview> {
    if (this.policySelected()) return fail('NOT_READY');
    if (this.active || this.policyOwner.busy) return fail('QUOTA_EXCEEDED');
    this.invalidate();
    return this.prepareExact(input, fence);
  }
  /** The policy-selected route obtains one transient token before preview but
   * never treats it as consent; the normal confirm step remains mandatory. */
  async prepareWithCredential(
    input: DenseRequest,
    classification: Classification,
    token: string,
    fence?: MachineFence,
  ): Promise<DensePreview> {
    const { policy, attempt } = this.beginCredentialAttempt(classification, token, fence);
    try {
      const preview = await this.prepareExact(input, undefined, attempt);
      await policy.gate.drain();
      if (!this.isPreviewCurrent(preview)) return fail('CANCELLED');
      return preview;
    } catch (error) {
      this.policyOwner.retireAttempt(attempt);
      throw error;
    } finally {
      this.policyOwner.settleAttempt(attempt, false);
    }
  }
  private beginCredentialAttempt(
    classification: Classification,
    token: string,
    fence?: MachineFence,
  ): { policy: DensePolicyPort; attempt: PolicyAttempt } {
    const policy = this.policyPort;
    if (fence || !policy?.selected() || !['synthetic', 'public'].includes(classification))
      return fail('NOT_READY');
    if (this.active || this.policyOwner.busy || policy.gate.busy) return fail('BUSY');
    this.invalidate();
    if (!policy.admit() || this.active || policy.gate.busy) return fail('BUSY');
    const config = this.config(),
      owner = {},
      ownerId = randomUUID(),
      configuration = configDigest('embedding', config);
    if (!policy.admit() || !policy.selected() || this.active) return fail('BUSY');
    const attempt = this.policyOwner.begin(
      policy,
      owner,
      ownerId,
      classification,
      configuration,
      token,
    );
    return { policy, attempt };
  }
  private capturePreparation(
    input: DenseRequest,
    fence?: MachineFence,
    policyAttempt?: PolicyAttempt,
  ): Preparation {
    if (this.active) return fail('QUOTA_EXCEEDED');
    const config = this.config();
    if (
      fence &&
      (configDigest('embedding', config) !== fence.digest || fence.expiresUnixMs <= this.now())
    )
      return fail('CANCELLED');
    const operation = prepareDenseRequest(input, config);
    const revision = this.revision,
      abort = new AbortController(),
      expiresUnixMs = Math.min(
        this.now() + (policyAttempt ? 30000 : 300000),
        fence?.expiresUnixMs ?? Infinity,
      );
    this.abort = abort;
    const digest = configDigest('embedding', config);
    if (policyAttempt && policyAttempt.configuration !== digest) return fail('CANCELLED');
    let revoked = false;
    const current = (): boolean => {
      try {
        if (
          this.disposed ||
          abort.signal.aborted ||
          revision !== this.revision ||
          this.now() >= expiresUnixMs ||
          this.policySelected() !== !!policyAttempt ||
          configDigest('embedding', this.config()) !== digest ||
          !operation.paths.every((path) => this.port.allowedPath(path))
        )
          revoked = true;
      } catch {
        revoked = true;
      }
      return !revoked;
    };
    if (policyAttempt)
      this.policyOwner.configure(policyAttempt, abort, expiresUnixMs, current, () => this.now());
    return { operation, config, abort, expiresUnixMs, current, policyAttempt };
  }
  private async executePreparation(captured: Preparation): Promise<DensePreview> {
    const { operation, config, abort, expiresUnixMs, current, policyAttempt } = captured;
    if (!current()) return fail('DISCLOSURE_DENIED');
    const lease = await this.engine.captureDenseCorpus(
      operation.paths,
      MAX_API_VECTORS,
      abort.signal,
    );
    if (!current() || !lease.current() || lease.rootId !== this.rootId) return fail('SOURCE_STALE');
    // All document batches are deterministically planned and policy-checked
    // before disclosure is shown, so confirm can never narrow a denied plan.
    if (policyAttempt) {
      await this.policyOwner.prepareCorpus(lease, config, operation, policyAttempt, expiresUnixMs);
      if (!this.policyOwner.currentPolicy(policyAttempt)) return fail('CANCELLED');
    }
    if (!current() || !lease.current()) return fail('CANCELLED');
    const preview = projectDensePreview(lease, operation, config, expiresUnixMs);
    if (policyAttempt) this.policyOwner.addPreviewBindings(preview, policyAttempt);
    this.prepared = {
      preview,
      lease,
      abort,
      current: () =>
        current() &&
        lease.current() &&
        (!policyAttempt || this.policyOwner.currentPolicy(policyAttempt)),
      policy: policyAttempt,
    };
    return structuredClone(preview);
  }
  private async prepareExact(
    input: DenseRequest,
    fence?: MachineFence,
    policyAttempt?: PolicyAttempt,
  ): Promise<DensePreview> {
    const captured = this.capturePreparation(input, fence, policyAttempt);
    const execute = () => this.executePreparation(captured);
    const job = policyAttempt ? Promise.resolve().then(execute) : execute();
    this.active = job;
    try {
      return await job;
    } finally {
      if (this.active === job) this.active = undefined;
    }
  }
  /** Reuse the authoritative corpus and store verification at deferred result delivery.
   * No new disclosure, provider operation or independent source parser. */
  async verifyMachineResult(
    operation: Extract<DenseRequest, { kind: 'search' }>,
    fence: MachineFence,
    result: ApiRetrievalResult,
    signal: AbortSignal,
  ): Promise<() => boolean> {
    if (this.policySelected() || this.active || !this.store) return fail('NOT_READY');
    const revision = this.revision,
      store = this.store,
      abort = new AbortController();
    const cancel = () => abort.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const current = () =>
      !this.disposed &&
      !abort.signal.aborted &&
      revision === this.revision &&
      this.now() < fence.expiresUnixMs &&
      this.store === store &&
      configDigest('embedding', this.config()) === fence.digest &&
      operation.paths.every((path) => this.port.allowedPath(path));
    this.abort = abort;
    const job = verifyDenseMachineResult({
      operation,
      result,
      signal,
      abort,
      engine: this.engine,
      store,
      rootId: this.rootId,
      configNow: () => this.config(),
      current,
    });
    this.active = job;
    try {
      const verify = await job;
      if (!verify()) return fail('SOURCE_STALE');
      return verify;
    } catch {
      return fail('SOURCE_STALE');
    } finally {
      signal.removeEventListener('abort', cancel);
      if (this.active === job) this.active = undefined;
      if (this.abort === abort) this.abort = undefined;
    }
  }
  private consumePreview(
    preview: DensePreview,
    classification: Classification,
    token: string,
  ): Binding {
    if (this.active) return fail('QUOTA_EXCEEDED');
    const binding = this.prepared;
    this.prepared = undefined;
    if (!binding) return fail('DISCLOSURE_DENIED');
    const { preview: approved, current, policy: policyAttempt } = binding;
    try {
      if (
        !['synthetic', 'public'].includes(classification) ||
        canonical(approved) !== canonical(preview) ||
        (policyAttempt && (classification !== policyAttempt.classification || token !== ''))
      )
        return fail('DISCLOSURE_DENIED');
      if (!current()) return fail('CANCELLED');
    } catch (error) {
      this.policyOwner.retireAttempt(policyAttempt);
      throw error;
    }
    return binding;
  }
  private async executeConfirmation(
    binding: Binding,
    token: string,
    consent: ReturnType<typeof createDenseConsent>,
  ): Promise<DenseIndexResult | ApiRetrievalResult> {
    const { lease, abort, current, policy: policyAttempt } = binding;
    const { scopeId, expiresUnixMs } = consent;
    if (policyAttempt && !current()) return fail('CANCELLED');
    try {
      await this.port.admitStorage();
    } catch {
      return fail('NOT_READY');
    }
    if (!current()) return fail('CANCELLED');
    const root = await trustedVaultRoot(this.rootPath);
    if (root.id !== scopeId || !current()) return fail('SOURCE_STALE');
    const store = this.store ?? (await AdvancedRetrievalStore.open(root, this.pluginId));
    if (!current()) return fail('CANCELLED');
    this.store = store;
    this.indexer ??= new ApiDenseIndexManager(this.engine, store);
    this.searcher ??= new ApiDenseSearch(store);
    if (!current()) return fail('CANCELLED');
    const context = { signal: abort.signal, deadlineUnixMs: expiresUnixMs };
    const exactToken = policyAttempt ? this.policyOwner.secret(policyAttempt) : token;
    if (!exactToken) return fail('CANCELLED');
    return dispatchConfirmedDense({
      lease,
      current,
      policyOwner: this.policyOwner,
      policyAttempt,
      engine: this.engine,
      indexer: this.indexer,
      searcher: this.searcher,
      exactToken,
      context,
      ...consent,
    });
  }
  async confirm(
    preview: DensePreview,
    classification: Classification,
    token: string,
  ): Promise<DenseIndexResult | ApiRetrievalResult> {
    const binding = this.consumePreview(preview, classification, token);
    const { preview: approved, lease, abort, current, policy: policyAttempt } = binding;
    if (policyAttempt) this.policyOwner.startConfirmation(policyAttempt);
    const consent = createDenseConsent({
      approved,
      lease,
      current,
      allowedPath: (path) => this.port.allowedPath(path),
      classification,
      policyOwner: this.policyOwner,
      policyAttempt,
    });
    const execute = () => this.executeConfirmation(binding, token, consent);
    const job = policyAttempt ? Promise.resolve().then(execute) : execute();
    this.active = job;
    try {
      const result = await job;
      if (policyAttempt) this.policyOwner.recordResult(policyAttempt, result, current);
      return result;
    } finally {
      if (policyAttempt) this.policyOwner.finishConfirmation(policyAttempt);
      if (this.active === job) this.active = undefined;
      if (this.abort === abort) this.abort = undefined;
    }
  }
}
