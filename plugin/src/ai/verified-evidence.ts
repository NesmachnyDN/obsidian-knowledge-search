import { type EvidenceHit } from '../standalone/contracts';
import { ProviderFailure, type ProviderConfig, type CallContext } from './contracts';
import { projectDisclosure, type Classification, type DisclosureGrant } from './disclosure';
import { sameGenerationPolicy, type GenerationPolicyBinding } from './generation-policy';
import { pilotConfig } from './loopback-json';
import {
  bindActiveDeadline,
  remainingOperationMs,
  expireActiveDeadline,
  deadlineFailure,
} from './active-deadline';

export type ClassifiedHit = { hit: EvidenceHit; classification: Classification };
export type EvidenceApproval = {
  config: ProviderConfig;
  scopeId: string;
  query: { text: string; classification: Classification };
  candidates: readonly ClassifiedHit[];
  grant: DisclosureGrant;
};
/** Own one instance per search controller. The trusted host supplies the grant,
 * verifies current original bytes and invalidates the lifecycle guard on changes.
 * No provider-produced text, source ID or citation ever becomes local evidence. */
export class VerifiedEvidenceOperation {
  private busy = false;
  // A non-cancellable filesystem syscall may settle late. Admit at most two
  // outstanding reads, including abandoned ones, across operations.
  private pendingVerification = 0;
  private verifyBounded(
    hit: EvidenceHit,
    verify: (hit: EvidenceHit) => Promise<void>,
    context: CallContext,
    check: () => void,
  ): Promise<void> {
    const remaining = remainingOperationMs(context);
    if (this.pendingVerification >= 2) return Promise.reject(new ProviderFailure('QUOTA_EXCEEDED'));
    this.pendingVerification++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: ProviderFailure): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener('abort', cancel);
        const failure = deadlineFailure(context, error);
        if (failure) reject(failure);
        else resolve();
      };
      const cancel = () => finish(new ProviderFailure('CANCELLED'));
      const timer = setTimeout(() => {
        expireActiveDeadline(context);
        finish(new ProviderFailure('TIMEOUT'));
      }, remaining);
      context.signal.addEventListener('abort', cancel, { once: true });
      // Both success and rejection are observed even after timeout/abort.
      Promise.resolve()
        .then(() => {
          try {
            check();
          } catch (error) {
            finish(error instanceof ProviderFailure ? error : new ProviderFailure('CANCELLED'));
            return;
          }
          return verify(hit);
        })
        .then(
          () => {
            this.pendingVerification--;
            finish();
          },
          () => {
            this.pendingVerification--;
            finish(new ProviderFailure('SOURCE_STALE'));
          },
        );
      if (context.signal.aborted) cancel();
    });
  }
  async run<T>(
    role: 'reranking' | 'generation' | 'embedding',
    approval: EvidenceApproval,
    context: CallContext,
    verify: (hit: EvidenceHit) => Promise<void>,
    current: () => boolean,
    invoke: (
      config: ProviderConfig,
      input: import('./contracts').AuthorizedCandidates,
      context: CallContext,
    ) => Promise<T>,
    queryOnly = false,
    policyCheck?: () => Promise<GenerationPolicyBinding>,
  ): Promise<{ result: T; evidence: readonly EvidenceHit[] }> {
    if (this.busy) throw new ProviderFailure('QUOTA_EXCEEDED');
    const config = pilotConfig(approval.config);
    if (
      !Array.isArray(approval.candidates) ||
      (queryOnly
        ? role !== 'embedding' ||
          approval.candidates.length !== 0 ||
          approval.grant.sources.length !== 0
        : approval.candidates.length < 1) ||
      approval.candidates.length > config.limits.maxCandidates
    )
      throw new ProviderFailure('LIMIT_EXCEEDED');
    const snapshot = structuredClone(approval);
    if (!Number.isSafeInteger(context.deadlineUnixMs)) throw new ProviderFailure('CONFIG_INVALID');
    context =
      role === 'embedding' && !snapshot.grant.notePolicyBinding
        ? {
            signal: context.signal,
            deadlineUnixMs: Math.min(context.deadlineUnixMs, Date.now() + config.limits.timeoutMs),
          }
        : bindActiveDeadline(context, config.limits.timeoutMs, snapshot.grant?.expiresUnixMs);
    const check = (): void => {
      remainingOperationMs(context);
      const valid = current();
      remainingOperationMs(context);
      if (!valid) throw new ProviderFailure('CANCELLED');
    };
    const verifyAll = async (): Promise<void> => {
      for (const { hit } of snapshot.candidates) {
        check();
        await this.verifyBounded(structuredClone(hit), verify, context, check);
        check();
      }
    };
    if (!!snapshot.grant.notePolicyBinding !== !!policyCheck)
      throw new ProviderFailure('DISCLOSURE_DENIED');
    let policy: GenerationPolicyBinding | undefined;
    const recheckPolicy = async () => {
      if (!policyCheck) return;
      check();
      const renewed = await policyCheck();
      check();
      if (!sameGenerationPolicy(snapshot.grant.notePolicyBinding, renewed))
        throw new ProviderFailure('DISCLOSURE_DENIED');
      policy = renewed;
    };
    const projection = () =>
      projectDisclosure(
        role,
        config,
        snapshot.scopeId,
        snapshot.query,
        snapshot.candidates.map(({ hit, classification }) => ({
          text: hit.originalExcerpt,
          sourceId: hit.sourceId,
          sourceSha256: hit.sourceSha256,
          classification,
        })),
        snapshot.grant,
        context.signal,
        Date.now(),
        policy,
      );
    this.busy = true;
    try {
      check();
      if (!policyCheck) projection();
      await verifyAll();
      check();
      if (policyCheck) {
        await recheckPolicy();
        check();
      }
      const result = await invoke(config, projection(), context);
      check();
      if (!policyCheck) projection();
      await verifyAll();
      check();
      if (policyCheck) {
        await recheckPolicy();
        check();
      }
      projection();
      remainingOperationMs(context);
      return { result, evidence: snapshot.candidates.map((c) => c.hit) };
    } catch (error) {
      throw deadlineFailure(context) ?? error;
    } finally {
      this.busy = false;
    }
  }
}
