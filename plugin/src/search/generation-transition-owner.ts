import { ProviderFailure } from '../ai/contracts';
import type { PreparedEvidenceRole } from './prepared-evidence-preview-owner';

export type GenerationTransition = Readonly<{
  owner: object;
  role: PreparedEvidenceRole;
  viewOwner: object;
}>;

/** Owns one credential-bearing role handoff until it is exactly released or cut. */
export class GenerationTransitionOwner {
  private transition?: GenerationTransition;

  current(): GenerationTransition | undefined {
    return this.transition;
  }

  claim(owner: object, role: PreparedEvidenceRole, viewOwner: object): GenerationTransition {
    if (this.transition) throw new ProviderFailure('BUSY');
    const transition = Object.freeze({ owner, role, viewOwner });
    this.transition = transition;
    return transition;
  }

  release(transition: GenerationTransition): boolean {
    if (this.transition !== transition) return false;
    this.transition = undefined;
    return true;
  }

  cut(role?: PreparedEvidenceRole): GenerationTransition | undefined {
    const transition = this.transition;
    if (!transition || (role && transition.role !== role)) return undefined;
    this.transition = undefined;
    return transition;
  }
}
