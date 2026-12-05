import type { BigIntStats } from 'node:fs';
import { hash, isDigest } from './source-contracts';
import { BOUNDS, StandaloneError } from './shared';
import { attachmentSourceByteLimit } from './document-formats';

export type DescriptorObservation = { bytes: Uint8Array; version: string[]; info: BigIntStats };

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
export type VerifiedOriginalRead = Readonly<{
  bytes: Uint8Array;
  proof: DescriptorLifecycleProof;
}>;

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

export function originalVersionId(
  rootId: string,
  path: string,
  sha256: string,
  fields: string[],
): string {
  return hash(JSON.stringify(['oks-original-version-v1', rootId, path, sha256, fields]));
}
export function versionProof(
  rootId: string,
  relative: string,
  observed: { bytes: Uint8Array; version: string[] },
): OriginalVersionProof {
  const sha256 = hash(observed.bytes);
  return Object.freeze({
    rootId: rootId,
    sourceId: relative,
    sha256,
    versionId: originalVersionId(rootId, relative, sha256, observed.version),
  });
}

/** Projection only; never opens or authenticates an original. */
export function verifiedOriginalRead(
  rootId: string,
  relative: string,
  observed: DescriptorObservation,
): VerifiedOriginalRead {
  const birthtime = observed.info.birthtimeNs;
  // Linux filesystems which cannot supply a real creation time must not
  // manufacture an identity from mutable timestamps.
  if (birthtime <= 0n) throw new StandaloneError('LIFECYCLE_IDENTITY_UNSUPPORTED');
  const version = versionProof(rootId, relative, observed);
  const proof = Object.freeze({
    version,
    stableIdentity: hash(
      JSON.stringify([
        'oks-lifecycle-descriptor-identity-v1',
        rootId,
        observed.info.dev.toString(),
        observed.info.ino.toString(),
        birthtime.toString(),
      ]),
    ),
  });
  return Object.freeze({ bytes: observed.bytes, proof });
}

/** Shared validation of descriptor-bound bytes before policy interpretation. */
export function verifiedOriginalDigest(
  observed: VerifiedOriginalRead,
  rootId: string,
  sourceId: string,
  expectedSha256?: string,
): string {
  const { bytes, proof } = observed,
    v = proof?.version;
  const maximum = attachmentSourceByteLimit(sourceId) ?? BOUNDS.fileBytes;
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > maximum ||
    !v ||
    v.rootId !== rootId ||
    v.sourceId !== sourceId ||
    (expectedSha256 !== undefined && v.sha256 !== expectedSha256) ||
    !isDigest(v.versionId) ||
    !isDigest(proof.stableIdentity) ||
    hash(bytes) !== v.sha256
  )
    throw new StandaloneError('SOURCE_CHANGED');
  return hash(JSON.stringify([v.rootId, v.sourceId, v.sha256, v.versionId, proof.stableIdentity]));
}
