import type { GeneratedEvidenceClaim } from '../ai/generation-evidence';
import { ProviderFailure } from '../ai/contracts';
import type { EvidenceHit } from '../standalone/contracts';
import type { ScopeSnapshot } from '../standalone/chat-scope';
import type { NavigationAuthority } from './navigation';

type RetainedHistoryTurn = Readonly<{
  generationId: string;
  claims: readonly GeneratedEvidenceClaim[];
}>;

type VerifiedScope = Readonly<{
  snapshot: Readonly<ScopeSnapshot>;
  verify(): Promise<void>;
}>;

type CheckedOperation = Readonly<{
  read<T>(current: () => void, effect: () => Promise<T>): Promise<T>;
}>;

type CitationVerifier = Readonly<{
  verify(citation: EvidenceHit): Promise<void>;
}>;

export type RetainedHistoryProof = Readonly<{
  operation: CheckedOperation;
  current: () => void;
  history: readonly RetainedHistoryTurn[];
  scope: VerifiedScope;
  citations: CitationVerifier;
}>;

/**
 * Rechecks retained local evidence and hands off immediately after the final
 * lease proof, under the same operation and without granting provider authority.
 */
export async function verifyRetainedHistory<T>(
  proof: RetainedHistoryProof,
  complete: (authority: NavigationAuthority) => T | Promise<T>,
): Promise<T> {
  const verifyScope = () => proof.operation.read(proof.current, () => proof.scope.verify());
  await verifyScope();
  const versions = new Map(
    proof.scope.snapshot.sources.map((source) => [source.sourceId, source.sourceSha256]),
  );
  for (const turn of proof.history)
    for (const claim of turn.claims)
      for (const citation of claim.citations) {
        if (
          versions.get(citation.sourceId) !== citation.sourceSha256 ||
          citation.indexGenerationId !== turn.generationId
        )
          throw new ProviderFailure('SOURCE_STALE');
        await proof.operation.read(proof.current, () =>
          proof.citations.verify(structuredClone(citation)),
        );
      }
  await verifyScope();
  return complete(Object.freeze({ current: proof.current, verify: verifyScope }));
}
