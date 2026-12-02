/** Source-only v5: no model, tokenizer, chunk generation or OCR admission. */
import {
  IngestError,
  MAX_REQUEST,
  MAX_RESPONSE,
  canonicalFrame,
  decodeFrame,
  validRelative,
  validateProjectedSource,
  type IngestSource,
  type IngestStatus,
} from './protocol';
import { isDigest, isRecord } from '../standalone/source-contracts';

import { sourceOnlyRoute, type ExtractionProfile } from '../standalone/document-formats';

export const EXTRACTION_VERSION = 5 as const;
export const EXTRACTION_MAX_RESPONSE = 64 * 1024 * 1024;
export const EXTRACTION_MAX_BLOCKS = 65536;
export type { ExtractionProfile } from '../standalone/document-formats';
export type RuntimeIdentity = Readonly<{ buildId: string; runtimeId: string }>;
export type ExtractionConfig = { enabled: boolean; interpreter: string; entry: string };
export type ExtractionRequest = {
  protocolVersion: typeof EXTRACTION_VERSION;
  requestId: string;
  operation: 'extract';
  rootPath: string;
  sourcePath: string;
  scopeId: string;
  expectedSha256: string;
  profileId: ExtractionProfile;
  deadlineUnixMs: number;
  buildId?: string;
  runtimeId?: string;
};
export type ExtractionReply = {
  protocolVersion: typeof EXTRACTION_VERSION;
  requestId: string;
  operation: 'extract';
  status: IngestStatus;
  source: IngestSource | null;
  error: string | null;
};
function bad(): never {
  throw new IngestError('ADVANCED_PROTOCOL_INVALID');
}
function exact(v: unknown, keys: string[]): v is Record<string, unknown> {
  return (
    isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k))
  );
}
export function extractionProfile(path: string): ExtractionProfile {
  if (!validRelative(path)) bad();
  const route = sourceOnlyRoute(path);
  return route ? route.profileId : bad();
}
export function extractionRequest(v: unknown): Buffer {
  if (
    !exact(v, [
      'protocolVersion',
      'requestId',
      'operation',
      'rootPath',
      'sourcePath',
      'scopeId',
      'expectedSha256',
      'profileId',
      'deadlineUnixMs',
      ...(isRecord(v) && Object.hasOwn(v, 'buildId') ? ['buildId', 'runtimeId'] : []),
    ]) ||
    v.protocolVersion !== EXTRACTION_VERSION ||
    v.operation !== 'extract' ||
    typeof v.requestId !== 'string' ||
    !/^[0-9a-f]{48}$/.test(v.requestId) ||
    !validRelative(v.sourcePath) ||
    !isDigest(v.scopeId) ||
    !isDigest(v.expectedSha256) ||
    (Object.hasOwn(v, 'buildId') && (!isDigest(v.buildId) || !isDigest(v.runtimeId))) ||
    v.profileId !== extractionProfile(v.sourcePath) ||
    typeof v.rootPath !== 'string' ||
    !v.rootPath.startsWith('/') ||
    v.rootPath.length > 4096 ||
    v.rootPath.includes('\0') ||
    v.rootPath.includes('\\') ||
    v.rootPath
      .split('/')
      .slice(1)
      .some((p) => !p || p === '.' || p === '..') ||
    !Number.isSafeInteger(v.deadlineUnixMs) ||
    Number(v.deadlineUnixMs) <= 0 ||
    Number(v.deadlineUnixMs) >= Number.MAX_SAFE_INTEGER
  )
    bad();
  return canonicalFrame(v, MAX_REQUEST);
}
export function parseExtractionFrame(frame: Buffer, req: ExtractionRequest): ExtractionReply {
  extractionRequest(req);
  const v = decodeFrame(frame, EXTRACTION_MAX_RESPONSE);
  if (
    !exact(v, ['protocolVersion', 'requestId', 'operation', 'status', 'source', 'error']) ||
    v.protocolVersion !== EXTRACTION_VERSION ||
    v.requestId !== req.requestId ||
    v.operation !== 'extract' ||
    typeof v.status !== 'string' ||
    !['ok', 'partial', 'empty', 'failed', 'unsupported'].includes(v.status)
  )
    bad();
  if (v.status === 'failed' || v.status === 'unsupported') {
    if (
      v.source !== null ||
      typeof v.error !== 'string' ||
      ![
        'SOURCE_REJECTED',
        'SOURCE_STALE',
        'ADVANCED_RESOURCE_REFUSED',
        'ADVANCED_TIMEOUT',
        'EXTRACTION_FAILED',
      ].includes(v.error)
    )
      bad();
  } else {
    if (v.error !== null || v.source === null) bad();
    const source = validateProjectedSource(
      v.source,
      req,
      v.status as IngestStatus,
      EXTRACTION_MAX_BLOCKS,
    );
    if (
      (v.status === 'empty' && source.blocks.length !== 0) ||
      (v.status === 'ok' && source.blocks.length === 0) ||
      source.blocks.some((b) => b.locator.nativeRepresentation?.startsWith('ocr'))
    )
      bad();
  }
  return v as ExtractionReply;
}

export type IdentityRequest = {
  protocolVersion: 5;
  requestId: string;
  operation: 'identity';
  deadlineUnixMs: number;
};
export function identityRequest(req: IdentityRequest): Buffer {
  if (
    !exact(req, ['protocolVersion', 'requestId', 'operation', 'deadlineUnixMs']) ||
    req.protocolVersion !== 5 ||
    req.operation !== 'identity' ||
    !/^[0-9a-f]{48}$/.test(req.requestId) ||
    !Number.isSafeInteger(req.deadlineUnixMs) ||
    req.deadlineUnixMs <= 0
  )
    bad();
  return canonicalFrame(req, MAX_REQUEST);
}
export function parseIdentityFrame(frame: Buffer, req: IdentityRequest): RuntimeIdentity {
  identityRequest(req);
  const v = decodeFrame(frame, 1024);
  if (
    !exact(v, ['protocolVersion', 'requestId', 'operation', 'status', 'buildId', 'runtimeId']) ||
    v.protocolVersion !== 5 ||
    v.requestId !== req.requestId ||
    v.operation !== 'identity'
  )
    bad();
  if (v.status === 'failed' && v.buildId === null && v.runtimeId === null)
    throw new IngestError('ADVANCED_RESOURCE_REFUSED');
  if (v.status !== 'ok' || !isDigest(v.buildId) || !isDigest(v.runtimeId)) bad();
  return Object.freeze({ buildId: v.buildId, runtimeId: v.runtimeId });
}
