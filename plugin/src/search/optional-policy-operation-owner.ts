import { ProviderFailure, type CallContext } from '../ai/contracts';
import type { PreparedEvidenceRole } from './prepared-evidence-preview-owner';

type PolicyPreparation<Preview extends object> = {
  readonly role: PreparedEvidenceRole;
  readonly abort: AbortController;
  pending?: Preview;
  context?: CallContext;
};

/** Owns exact identities for asynchronous policy preparation and source-local read-only preview. */
export class OptionalPolicyOperationOwner<Preview extends object, Local extends object> {
  private preparation?: PolicyPreparation<Preview>;
  private localPreview?: Local;

  currentPreparation(): Readonly<PolicyPreparation<Preview>> | undefined {
    return this.preparation;
  }

  claimPreparation(role: PreparedEvidenceRole): Readonly<PolicyPreparation<Preview>> {
    if (this.preparation) throw new ProviderFailure('BUSY');
    const preparation = { role, abort: new AbortController() };
    this.preparation = preparation;
    return preparation;
  }

  bindPreparation(
    preparation: Readonly<PolicyPreparation<Preview>>,
    pending: Preview | undefined,
    context?: CallContext,
  ): void {
    const current = this.preparation;
    if (current !== preparation) throw new ProviderFailure('CANCELLED');
    current.pending = pending;
    if (context) current.context = context;
  }

  releasePreparation(preparation: Readonly<PolicyPreparation<Preview>>): boolean {
    if (this.preparation !== preparation) return false;
    this.preparation = undefined;
    return true;
  }

  currentLocalPreview(): Local | undefined {
    return this.localPreview;
  }

  claimLocalPreview(preview: Local): boolean {
    if (this.localPreview) return false;
    this.localPreview = preview;
    return true;
  }

  releaseLocalPreview(preview: Local): boolean {
    if (this.localPreview !== preview) return false;
    this.localPreview = undefined;
    return true;
  }
}
