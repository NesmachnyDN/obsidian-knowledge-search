import type { BigIntStats } from 'node:fs';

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
