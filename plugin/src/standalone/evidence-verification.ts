import {
  BOUNDS,
  hash,
  isDigest,
  StandaloneError,
  validPath,
  type EvidenceHit,
  type SourceLocator,
} from './contracts';

export type Position = { line: number; ch: number };
export type VerifiedSpan = { text: string; from: Position; to: Position };

function reject(): never {
  throw new StandaloneError('NAVIGATION_REJECTED');
}

function validEnvelope(hit: EvidenceHit, bytes: Uint8Array): boolean {
  return (
    validPath(hit.sourceId) &&
    isDigest(hit.sourceSha256) &&
    bytes.length <= BOUNDS.fileBytes &&
    hash(bytes) === hit.sourceSha256 &&
    Array.isArray(hit.sourceLocators) &&
    hit.sourceLocators.length === 1 &&
    typeof hit.originalExcerpt === 'string'
  );
}

function validLocator(
  loc: EvidenceHit['sourceLocators'][number] | undefined,
  digest: string,
  size: number,
): loc is SourceLocator {
  return (
    !!loc &&
    loc.locatorKind === 'markdown' &&
    loc.sourceVersion === digest &&
    ['byteStart', 'byteEnd', 'charStart', 'charEnd', 'lineStart', 'lineEnd', 'blockOrder'].every(
      (k) =>
        Number.isSafeInteger(loc[k as keyof typeof loc]) && Number(loc[k as keyof typeof loc]) >= 0,
    ) &&
    loc.byteEnd > loc.byteStart &&
    loc.byteEnd <= size &&
    loc.charEnd > loc.charStart &&
    loc.lineStart >= 1 &&
    loc.lineEnd === loc.lineStart
  );
}

function verifyDecodedSpan(hit: EvidenceHit, bytes: Uint8Array, loc: SourceLocator): VerifiedSpan {
  const decode = (b: Uint8Array): string =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
  const text = decode(bytes);
  const prefix = decode(bytes.subarray(0, loc.byteStart));
  const excerpt = decode(bytes.subarray(loc.byteStart, loc.byteEnd));
  const lines = text.split(/\r\n|\r|\n/);
  if (
    excerpt !== hit.originalExcerpt ||
    [...prefix].length !== loc.charStart ||
    [...excerpt].length !== loc.charEnd - loc.charStart ||
    /[\r\n]/.test(excerpt) ||
    prefix.split(/\r\n|\r|\n/).length !== loc.lineStart ||
    lines[loc.lineStart - 1] !== excerpt ||
    (prefix !== '' && !/[\r\n]$/.test(prefix))
  )
    return reject();
  return {
    text,
    from: { line: loc.lineStart - 1, ch: 0 },
    to: { line: loc.lineEnd - 1, ch: excerpt.length },
  };
}

/** Pure validation of original raw bytes, Unicode codepoints and physical lines. */
export function verifySpan(hit: EvidenceHit, bytes: Uint8Array): VerifiedSpan {
  if (!validEnvelope(hit, bytes)) return reject();
  const loc = hit.sourceLocators[0];
  if (!validLocator(loc, hit.sourceSha256, bytes.length)) return reject();
  try {
    return verifyDecodedSpan(hit, bytes, loc);
  } catch {
    return reject();
  }
}
