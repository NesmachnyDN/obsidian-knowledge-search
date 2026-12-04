import { canonical } from '../advanced/protocol';
import type { EvidenceHit } from '../standalone/contracts';
import type { SelectedCorpus } from '../standalone/engine';
import type { ProviderConfig, CallContext } from './contracts';
import type { GenerationCredentialStamp } from './generation-credential';
import {
  sameGenerationPolicy,
  type GenerationPolicyBinding,
  type ProcessingPolicyInput,
  type ProcessingPolicyPort,
} from './generation-policy';
import type { EmbeddingPolicyScope } from './embedding-policy';
import type { DenseIndexResult } from './dense-index-manager';
import type { ApiRetrievalResult } from './dense-retrieval';
import {
  densePolicyKey,
  planDensePolicyEntries,
  findDensePolicyScope,
  denseBindingsCurrent,
  requireDensePolicyPlan,
  requireDensePolicyRenewal,
  type PolicyEntry,
} from './dense-policy-plan';
import { bindActiveDeadline, remainingOperationMs } from './active-deadline';
import {
  denseHostFailure as fail,
  type Classification,
  type DensePolicyPort,
  type DenseRequest,
  type DensePreview,
} from './dense-host-contracts';

const attemptIdentity = Symbol();
type AttemptState = {
  readonly [attemptIdentity]: true;
  owner: object;
  ownerId: string;
  classification: Classification;
  configuration: string;
  stamp: GenerationCredentialStamp;
  port: ProcessingPolicyPort<'embedding'>;
  entries: Map<string, PolicyEntry>;
  retired: boolean;
  inFlight: boolean;
  completed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  context?: CallContext;
  current?: () => boolean;
  result?: DenseIndexResult | ApiRetrievalResult;
  resultFence?: () => boolean;
};

/** Internal exact identity. Only the attempt owner writes its mutable state. */
export type PolicyAttempt = Readonly<
  Pick<AttemptState, typeof attemptIdentity | 'classification' | 'configuration'>
>;

function stateOf(handle: PolicyAttempt): AttemptState {
  // The actual object never leaves this owner except as its nominal handle.
  return handle as AttemptState;
}

function beginAttemptState(
  policy: DensePolicyPort,
  owner: object,
  ownerId: string,
  classification: Classification,
  configuration: string,
  token: string,
): AttemptState {
  const credential = policy.credentials.beginExclusive(owner, configuration);
  let stamp: GenerationCredentialStamp;
  try {
    stamp = policy.credentials.complete(credential, token);
  } catch (error) {
    policy.credentials.releaseExclusive(owner);
    throw error;
  }
  const attempt: AttemptState = {
    [attemptIdentity]: true,
    owner,
    ownerId,
    classification,
    configuration,
    stamp,
    port: policy.policy,
    entries: new Map(),
    retired: false,
    inFlight: true,
    completed: false,
  };
  return attempt;
}

/** Owns one policy attempt and its exact credential/drain lifecycle. The host
 * retains its original transport job reservation and source retirement. */
export class DensePolicyAttemptOwner {
  private attempt?: AttemptState;
  private readingPolicy = false;
  constructor(
    private readonly policyPort: DensePolicyPort | undefined,
    private readonly selected: () => boolean,
    private readonly invalidateHost: () => void,
  ) {}
  get busy(): boolean {
    return !!this.attempt?.inFlight;
  }

  begin(
    policy: DensePolicyPort,
    owner: object,
    ownerId: string,
    classification: Classification,
    configuration: string,
    token: string,
  ): PolicyAttempt {
    const attempt = beginAttemptState(policy, owner, ownerId, classification, configuration, token);
    this.attempt = attempt;
    return attempt;
  }

  configure(
    handle: PolicyAttempt,
    abort: AbortController,
    expiresUnixMs: number,
    current: () => boolean,
    now: () => number,
  ): void {
    const policyAttempt = stateOf(handle);
    policyAttempt.context = bindActiveDeadline(
      { signal: abort.signal, deadlineUnixMs: expiresUnixMs },
      30000,
    );
    policyAttempt.current = current;
    policyAttempt.timer = setTimeout(
      () => {
        if (this.attempt === policyAttempt) {
          try {
            this.invalidateHost();
          } catch {
            console.warn('DENSE_POLICY_RETIREMENT_FAILED');
          }
        }
      },
      Math.max(0, expiresUnixMs - now()),
    );
  }

  retireCurrent(): void {
    this.retireAttempt(this.attempt);
  }

  /** The trusted host resolves scope from its own pinned plan, not the caller. */
  resolvedPolicyScope(input: ProcessingPolicyInput<'embedding'>): EmbeddingPolicyScope | null {
    const attempt = this.attempt;
    if (
      !attempt ||
      attempt.retired ||
      !this.selected() ||
      attempt.port !== this.policyPort?.policy ||
      input.hostId !== attempt.stamp.hostId ||
      input.credentialEpoch !== attempt.stamp.epoch ||
      input.ownerId !== attempt.ownerId
    )
      return null;
    return findDensePolicyScope(attempt.entries.values(), input);
  }
  private releaseAttempt(attempt: AttemptState): void {
    if (attempt.inFlight) return;
    this.policyPort?.credentials.releaseExclusive(attempt.owner);
    if (attempt.retired && this.attempt === attempt) this.attempt = undefined;
  }
  settleAttempt(handle: PolicyAttempt, release: boolean): void {
    const attempt = stateOf(handle);
    const finish = () => {
      attempt.inFlight = false;
      if (release || attempt.retired) this.releaseAttempt(attempt);
    };
    const gate = this.policyPort!.gate;
    if (gate.busy) void gate.drain().then(finish);
    else finish();
  }
  retireAttempt(handle: PolicyAttempt | undefined): void {
    if (!handle) return;
    const attempt = stateOf(handle);
    attempt.retired = true;
    if (attempt.timer !== undefined) clearTimeout(attempt.timer);
    attempt.timer = undefined;
    this.policyPort?.credentials.revoke(attempt.owner);
    this.releaseAttempt(attempt);
  }
  private liveAttempt(attempt: AttemptState, credential = true): boolean {
    try {
      if (
        this.attempt !== attempt ||
        attempt.retired ||
        !this.selected() ||
        attempt.port !== this.policyPort?.policy ||
        !attempt.current?.() ||
        !attempt.context ||
        remainingOperationMs(attempt.context) <= 0
      )
        return false;
      return (
        !credential ||
        this.policyPort!.credentials.current(attempt.owner, attempt.configuration, attempt.stamp)
      );
    } catch {
      return false;
    }
  }
  currentPolicy(handle: PolicyAttempt, credential = true): boolean {
    const attempt = stateOf(handle);
    if (this.readingPolicy) return false;
    this.readingPolicy = true;
    try {
      if (!this.liveAttempt(attempt, credential) || !attempt.entries.size) return false;
      return denseBindingsCurrent(attempt.entries.values(), attempt.port, () =>
        this.liveAttempt(attempt, credential),
      );
    } catch {
      return false;
    } finally {
      this.readingPolicy = false;
    }
  }
  isPolicyOperationCurrent(): boolean {
    const attempt = this.attempt;
    if (!attempt || attempt.completed) return false;
    if (this.currentPolicy(attempt)) return true;
    this.invalidateHost();
    return false;
  }
  isResultCurrent(result: DenseIndexResult | ApiRetrievalResult): boolean {
    const attempt = this.attempt;
    if (!attempt?.completed || !attempt.result || canonical(result) !== canonical(attempt.result))
      return false;
    if (this.currentPolicy(attempt, false) && attempt.resultFence?.()) return true;
    this.invalidateHost();
    return false;
  }

  async prepareCorpus(
    lease: SelectedCorpus,
    config: ProviderConfig,
    operation: DenseRequest,
    handle: PolicyAttempt,
    expiresUnixMs: number,
  ): Promise<void> {
    const attempt = stateOf(handle);
    for (const [key, entry] of planDensePolicyEntries(
      lease,
      config,
      operation,
      attempt,
      expiresUnixMs,
    )) {
      if (attempt.entries.has(key)) return fail('DISCLOSURE_DENIED');
      attempt.entries.set(key, entry);
    }
    for (const entry of attempt.entries.values()) await this.evaluatePolicy(attempt, entry);
  }

  addPreviewBindings(preview: DensePreview, handle: PolicyAttempt): void {
    const attempt = stateOf(handle);
    preview.credentialStamp = attempt.stamp;
    preview.policyBindings = [...attempt.entries.values()].map((entry) => entry.binding!);
    preview.policyClassification = attempt.classification;
  }

  startConfirmation(handle: PolicyAttempt): void {
    stateOf(handle).inFlight = true;
  }

  secret(handle: PolicyAttempt): string | undefined {
    const attempt = stateOf(handle);
    return this.policyPort?.credentials.secret(attempt.owner, attempt.configuration, attempt.stamp);
  }

  recordResult(
    handle: PolicyAttempt,
    result: DenseIndexResult | ApiRetrievalResult,
    current: () => boolean,
  ): void {
    const attempt = stateOf(handle);
    if (result.status !== 'ok') return;
    if (!current() || !attempt.resultFence?.()) return fail('CANCELLED');
    attempt.result = structuredClone(result);
    attempt.completed = true;
  }

  finishConfirmation(handle: PolicyAttempt): void {
    const attempt = stateOf(handle);
    this.policyPort!.credentials.revoke(attempt.owner);
    if (!attempt.completed) this.retireAttempt(attempt);
    this.settleAttempt(attempt, true);
  }

  bindResultFence(handle: PolicyAttempt, fence: () => boolean): void {
    stateOf(handle).resultFence = fence;
  }

  binding(
    handle: PolicyAttempt,
    purpose: 'query' | 'document',
    evidence: readonly EvidenceHit[],
  ): GenerationPolicyBinding | undefined {
    return stateOf(handle).entries.get(densePolicyKey(purpose, evidence))?.binding;
  }

  authorizePlan(handle: PolicyAttempt, batches: readonly (readonly EvidenceHit[])[]): void {
    requireDensePolicyPlan(stateOf(handle).entries, batches);
  }

  async renew(
    handle: PolicyAttempt,
    purpose: 'query' | 'document',
    query: string,
    evidence: readonly EvidenceHit[],
    binding: GenerationPolicyBinding | undefined,
  ): Promise<GenerationPolicyBinding> {
    const attempt = stateOf(handle);
    const entry = requireDensePolicyRenewal(attempt.entries, purpose, query, evidence, binding);
    const renewed = await this.evaluatePolicy(attempt, entry, true);
    if (!sameGenerationPolicy(renewed, binding)) return fail('DISCLOSURE_DENIED');
    return renewed;
  }

  private async evaluatePolicy(
    attempt: AttemptState,
    entry: PolicyEntry,
    renew = false,
  ): Promise<GenerationPolicyBinding> {
    if (!this.liveAttempt(attempt) || !attempt.context) return fail('CANCELLED');
    const binding = await this.policyPort!.gate.evaluate(
      attempt.port,
      entry.input,
      { signal: attempt.context.signal, deadlineUnixMs: entry.input.deadlineUnixMs },
      () => this.liveAttempt(attempt) && (!renew || this.currentPolicy(attempt)),
    );
    if (!this.liveAttempt(attempt)) return fail('CANCELLED');
    if (renew) {
      if (!sameGenerationPolicy(entry.binding, binding)) return fail('DISCLOSURE_DENIED');
    } else entry.binding = binding;
    return binding;
  }
}
