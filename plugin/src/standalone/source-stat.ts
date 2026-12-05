import type { BigIntStats } from 'node:fs';
import { BOUNDS, StandaloneError } from './shared';
import { validPath } from './source-contracts';
import { attachmentSourceByteLimit } from './document-formats';

export function regularOriginal(info: BigIntStats): boolean {
  return info.isFile() && !info.isSymbolicLink() && info.nlink === 1n;
}
export function versionFields(info: BigIntStats): string[] {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.birthtimeNs].map(
    (value) => value.toString(),
  );
}
export function sameVersion(a: BigIntStats, b: BigIntStats): boolean {
  return (
    regularOriginal(b) &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.birthtimeNs === b.birthtimeNs
  );
}
export function sameDirectory(a: BigIntStats, b: BigIntStats): boolean {
  return (
    b.isDirectory() &&
    !b.isSymbolicLink() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.birthtimeNs === b.birthtimeNs
  );
}

export function requireOriginalSize(
  relative: string,
  opened: BigIntStats,
  attachments: boolean,
): number {
  const maximum = validPath(relative)
    ? BOUNDS.fileBytes
    : attachments
      ? (attachmentSourceByteLimit(relative) ?? 0)
      : 0;
  if (!maximum || !regularOriginal(opened) || opened.size > BigInt(maximum) || opened.size < 0n)
    throw new StandaloneError('SOURCE_REJECTED');
  return maximum;
}
