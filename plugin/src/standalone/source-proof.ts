export type OriginalVersionProof = Readonly<{
  rootId: string;
  sourceId: string;
  sha256: string;
  versionId: string;
}>;
/**
 * Descriptor evidence for the lifecycle ledger.  This is deliberately a
 * separate shape: existing callers continue to receive OriginalVersionProof.
 * stableIdentity is evidence that two observed descriptors are the same
 * filesystem object, never evidence of an allowed lifecycle transition.
 */
export type DescriptorLifecycleProof = Readonly<{
  version: OriginalVersionProof;
  stableIdentity: string;
}>;
export type VerifiedOriginalRead = Readonly<{ bytes: Uint8Array; proof: DescriptorLifecycleProof }>;

export function sameLifecycleProof(
  a: DescriptorLifecycleProof,
  b: DescriptorLifecycleProof,
): boolean {
  return (
    a.stableIdentity === b.stableIdentity &&
    a.version.rootId === b.version.rootId &&
    a.version.sourceId === b.version.sourceId &&
    a.version.sha256 === b.version.sha256 &&
    a.version.versionId === b.version.versionId
  );
}
