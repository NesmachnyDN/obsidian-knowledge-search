import { ProviderFailure } from '../ai/contracts';
import type { PreparedEvidenceRole } from './prepared-evidence-preview-owner';

export type GenerationTransition = Readonly<{
  owner: object;
  role: PreparedEvidenceRole;
  viewOwner: object;
}>;

export type GenerationViewClosePort = Readonly<{
  owns(role: PreparedEvidenceRole, owner: object): boolean;
  cancel(role: PreparedEvidenceRole): void;
}>;

/**
 * Owns the optional-role view identities, synchronous admission scope and one
 * credential-bearing handoff. Controller-owned slots decide whether a view
 * owns a role; this owner only routes an exact view close to those slots.
 */
export class GenerationTransitionOwner {
  private transition?: GenerationTransition;
  private readonly defaultView = Object.freeze({});
  private readonly views = new WeakSet<object>();
  private admissionDepth = 0;

  view(): object {
    return this.defaultView;
  }

  createView(disposed: boolean): object {
    if (disposed) throw new ProviderFailure('NOT_READY');
    const owner = Object.freeze({});
    this.views.add(owner);
    return owner;
  }

  viewCurrent(owner: object, disposed: boolean): boolean {
    return !disposed && (owner === this.defaultView || this.views.has(owner));
  }

  admissionActive(): boolean {
    return this.admissionDepth !== 0;
  }

  /** The depth deliberately ends before a returned promise can settle. */
  duringAdmission<T>(action: () => T): T {
    this.admissionDepth++;
    try {
      return action();
    } finally {
      this.admissionDepth--;
    }
  }

  ownsView(
    role: PreparedEvidenceRole,
    owner: object,
    owns: GenerationViewClosePort['owns'],
  ): boolean {
    return (
      owns(role, owner) || (this.transition?.role === role && this.transition.viewOwner === owner)
    );
  }

  closeView(owner: object, port: GenerationViewClosePort): void {
    if (!this.views.delete(owner)) return;
    for (const role of ['generation', 'reranking'] as const) {
      if (this.ownsView(role, owner, port.owns)) port.cancel(role);
    }
  }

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
