/** Source-only v5: no model, tokenizer, chunk generation or OCR admission. */
import {
  IngestError,
  MAX_REQUEST,
  canonicalFrame,
  decodeFrame,
  validRelative,
  validateProjectedSource,
  type IngestSource,
  type IngestStatus,
} from './protocol';
import { RuntimeAdmissionError } from './runtime-admission';
import { isDigest, isRecord } from '../standalone/source-contracts';

import {
  profileMatchesFormat,
  sourceOnlyRoute,
  type ExtractionProfile,
} from '../standalone/document-formats';

export const EXTRACTION_VERSION = 5 as const;
export const EXTRACTION_MAX_RESPONSE = 64 * 1024 * 1024;
export const EXTRACTION_MAX_BLOCKS = 65536;
export type { ExtractionProfile } from '../standalone/document-formats';
export type RuntimeIdentity = Readonly<{ buildId: string; runtimeId: string }>;
export type ExtractionConfig = {
  enabled: boolean;
  interpreter: string;
  entry: string;
};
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
function validRootPath(path: unknown): boolean {
  return (
    typeof path === 'string' &&
    path.startsWith('/') &&
    path.length <= 4096 &&
    !path.includes('\0') &&
    !path.includes('\\') &&
    path
      .split('/')
      .slice(1)
      .every((p) => !!p && p !== '.' && p !== '..')
  );
}
function requestFields(value: unknown): value is Record<string, unknown> {
  return exact(value, [
    'protocolVersion',
    'requestId',
    'operation',
    'rootPath',
    'sourcePath',
    'scopeId',
    'expectedSha256',
    'profileId',
    'deadlineUnixMs',
    ...(isRecord(value) && Object.hasOwn(value, 'buildId') ? ['buildId', 'runtimeId'] : []),
  ]);
}
function validExtractionRoute(value: Record<string, unknown>): boolean {
  return (
    validRelative(value.sourcePath) &&
    profileMatchesFormat(value.sourcePath, value.profileId) &&
    isDigest(value.scopeId) &&
    isDigest(value.expectedSha256) &&
    (!Object.hasOwn(value, 'buildId') || (isDigest(value.buildId) && isDigest(value.runtimeId)))
  );
}
function validateExtractionRequest(v: unknown): asserts v is ExtractionRequest {
  if (
    !requestFields(v) ||
    v.protocolVersion !== EXTRACTION_VERSION ||
    v.operation !== 'extract' ||
    typeof v.requestId !== 'string' ||
    !/^[0-9a-f]{48}$/.test(v.requestId) ||
    !validExtractionRoute(v) ||
    !validRootPath(v.rootPath) ||
    !Number.isSafeInteger(v.deadlineUnixMs) ||
    Number(v.deadlineUnixMs) <= 0 ||
    Number(v.deadlineUnixMs) >= Number.MAX_SAFE_INTEGER
  )
    bad();
}
export function extractionRequest(v: unknown): Buffer {
  validateExtractionRequest(v);
  // The separately supervised legacy Python transport is not an admission
  // mechanism for a new bundled or experimental parser.
  if (v.profileId !== extractionProfile(v.sourcePath)) bad();
  return canonicalFrame(v, MAX_REQUEST);
}
export function parseExtractionFrame(frame: Buffer, req: ExtractionRequest): ExtractionReply {
  validateExtractionRequest(req);
  canonicalFrame(req, MAX_REQUEST);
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
function decodeIdentityReply(frame: Buffer, req: IdentityRequest) {
  identityRequest(req);
  const v = decodeFrame(frame, 1024);
  if (
    !exact(v, ['protocolVersion', 'requestId', 'operation', 'status', 'buildId', 'runtimeId']) ||
    v.protocolVersion !== 5 ||
    v.requestId !== req.requestId ||
    v.operation !== 'identity'
  )
    bad();
  return v;
}

// Only the packaged identity bootstrap can emit a bound v5 failure with EX_TEMPFAIL.
const IDENTITY_PRESSURE_EXIT = 75;
export function parseIdentityFrame(
  frame: Buffer,
  req: IdentityRequest,
  exitCode: number | null = 0,
): RuntimeIdentity {
  if (exitCode !== 0 && exitCode !== IDENTITY_PRESSURE_EXIT) throw new IngestError('ADVANCED_EXIT');
  const v = decodeIdentityReply(frame, req);
  if (v.status === 'failed' && v.buildId === null && v.runtimeId === null)
    throw exitCode === IDENTITY_PRESSURE_EXIT
      ? new RuntimeAdmissionError('pressure')
      : new IngestError('ADVANCED_RESOURCE_REFUSED');
  if (exitCode !== 0 || v.status !== 'ok' || !isDigest(v.buildId) || !isDigest(v.runtimeId)) bad();
  return Object.freeze({ buildId: v.buildId, runtimeId: v.runtimeId });
}
