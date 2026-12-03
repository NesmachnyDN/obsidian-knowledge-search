/** Owns the live operation slot for each independent evidence role. */
export type ActiveEvidenceRole = 'generation' | 'reranking';

export class ActiveEvidenceOperationOwner<Operation extends { abort: AbortController }> {
  private readonly operations: Partial<Record<ActiveEvidenceRole, Operation>> = {};

  get generation(): Operation | undefined {
    return this.current('generation');
  }
  get reranking(): Operation | undefined {
    return this.current('reranking');
  }

  claim(role: ActiveEvidenceRole, operation: Operation): boolean {
    if (this.operations[role]) return false;
    this.operations[role] = operation;
    return true;
  }

  current(role: ActiveEvidenceRole): Operation | undefined {
    return this.operations[role];
  }

  settles(role: ActiveEvidenceRole, operation: Operation): boolean {
    if (this.operations[role] !== operation) return false;
    delete this.operations[role];
    return true;
  }

  addAbortOwners(owners: Set<AbortController>): void {
    for (const operation of Object.values(this.operations) as Operation[])
      owners.add(operation.abort);
  }
}
