import os from 'node:os';
import { ProviderFailure } from '../ai/contracts';
import { cancelActiveDeadline, remainingOperationMs } from '../ai/active-deadline';
import { EvidencePreviewExpiryOwner } from './evidence-preview-expiry-owner';
import { PreparedEvidencePreviewOwner } from './prepared-evidence-preview-owner';
import {
  EVIDENCE_PREVIEW_TTL_MS,
  type BoundGenerationCredential,
  type EvidenceRole,
  type PendingEvidencePreview,
  type RerankPreview,
} from './optional-evidence-contracts';
import type { PreparationIdentity } from './optional-policy-preparation';

type PreviewAuthority = Readonly<{
  observeSource(): boolean;
  preparation(): PreparationIdentity | undefined;
  notificationVersion(): number;
  profileCurrent(preview: RerankPreview, checkConfig: boolean): boolean;
  configurationCurrent(preview: RerankPreview): boolean;
  credentialCurrent(credential: BoundGenerationCredential): boolean;
  policyCurrent(role: EvidenceRole, pending: PendingEvidencePreview): boolean;
  disposed(): boolean;
  revokeCredential(owner: object): void;
  retirePreparation(
    role: EvidenceRole,
    pending: PendingEvidencePreview,
    owner: AbortController,
    shared: boolean,
  ): void;
  publishExpired(role: EvidenceRole): void;
}>;

// Elapsed execution and suspend time are independent of wall time.
// Wall time is only an additional conservative fence.
function withinDeadline(pending: PendingEvidencePreview): boolean {
  const monotonic = performance.now(),
    boot = os.uptime(),
    wall = Date.now();
  return (
    Number.isFinite(monotonic) &&
    monotonic >= pending.monotonicStartedMs &&
    monotonic - pending.monotonicStartedMs < EVIDENCE_PREVIEW_TTL_MS &&
    Number.isFinite(boot) &&
    boot >= pending.bootStartedSeconds &&
    boot < pending.bootStartedSeconds + EVIDENCE_PREVIEW_TTL_MS / 1000 &&
    Number.isFinite(wall) &&
    wall < pending.preview.expiresUnixMs &&
    (pending.policyContext === undefined || remainingOperationMs(pending.policyContext) > 0)
  );
}

/** Owns the exact preview slot, expiry and credential-bearing read exclusion.
 * Credential, policy and shared retirement authorities remain with their existing owners.
 */
export class OptionalEvidencePreviewOwner {
  private readonly prepared = new PreparedEvidencePreviewOwner<PendingEvidencePreview>();
  private readonly expiry = new EvidencePreviewExpiryOwner<EvidenceRole, PendingEvidencePreview>(
    (role, pending) => this.expire(role, pending),
  );
  private readingCredential = false;

  constructor(private readonly authority: PreviewAuthority) {}

  get reading(): boolean {
    return this.readingCredential;
  }

  snapshot() {
    return this.prepared.snapshot();
  }

  timers() {
    return this.expiry.snapshot();
  }

  claim(role: EvidenceRole, pending: PendingEvidencePreview): void {
    if (!this.prepared.claim(role, pending)) throw new ProviderFailure('BUSY');
  }

  schedule(role: EvidenceRole, pending: PendingEvidencePreview, delay: number): void {
    this.expiry.schedule(role, pending, delay);
  }

  current(role: EvidenceRole, checkConfig = true): PendingEvidencePreview | undefined {
    if (!this.authority.observeSource()) return undefined;
    const pending = this.prepared.current(role);
    const credentialRead = role === 'generation' || !!pending?.credential;
    if (!pending || (credentialRead && this.readingCredential)) return undefined;
    if (this.unboundPreparation(pending)) return undefined;
    if (credentialRead) this.readingCredential = true;
    try {
      const version = this.authority.notificationVersion();
      if (withinDeadline(pending) && this.authorityCurrent(role, pending, checkConfig, version))
        return pending;
    } catch {
      // Unavailable clocks or authority checks cannot authorize disclosure.
    } finally {
      if (credentialRead) this.readingCredential = false;
    }
    this.expire(role, pending);
    return undefined;
  }

  // Unbound asynchronous preparation stays private; polling must not cancel it.
  private unboundPreparation(pending: PendingEvidencePreview): boolean {
    return !pending.preview.policy && this.authority.preparation()?.pending === pending;
  }

  private authorityCurrent(
    role: EvidenceRole,
    pending: PendingEvidencePreview,
    checkConfig: boolean,
    version: number,
  ): boolean {
    return (
      this.authority.profileCurrent(pending.preview, checkConfig) &&
      (role !== 'generation' || !!pending.credential) &&
      (!pending.credential ||
        ((!checkConfig || this.authority.configurationCurrent(pending.preview)) &&
          this.authority.credentialCurrent(pending.credential))) &&
      this.authority.policyCurrent(role, pending) &&
      (!pending.preview.policy || this.authority.notificationVersion() === version) &&
      (!pending.credential || this.authority.credentialCurrent(pending.credential)) &&
      this.prepared.current(role) === pending &&
      !this.authority.disposed()
    );
  }

  isCurrent(role: EvidenceRole, sequence: number, viewOwner?: object): boolean {
    const pending = this.current(role);
    return (
      !!pending &&
      pending.preview.sequence === sequence &&
      (!pending.credential ||
        viewOwner === undefined ||
        pending.credential.viewOwner === viewOwner) &&
      this.prepared.current(role) === pending &&
      !this.authority.disposed()
    );
  }

  clear(role: EvidenceRole, consume = false, shared = false): boolean {
    const pending = this.prepared.current(role);
    if (!consume && pending?.credential) this.authority.revokeCredential(pending.credential.owner);
    this.prepared.retire(role, pending);
    this.expiry.cancel(role);
    if (!consume && pending) {
      if (pending.policyContext) cancelActiveDeadline(pending.policyContext);
      const preparation = this.authority.preparation();
      if (preparation?.role === role && preparation.pending === pending) {
        if (preparation.context) cancelActiveDeadline(preparation.context);
        this.authority.retirePreparation(role, pending, preparation.abort, shared);
      }
    }
    return !!pending;
  }

  private expire(role: EvidenceRole, pending: PendingEvidencePreview): void {
    if (this.prepared.current(role) !== pending) return;
    this.clear(role);
    this.authority.publishExpired(role);
  }
}
