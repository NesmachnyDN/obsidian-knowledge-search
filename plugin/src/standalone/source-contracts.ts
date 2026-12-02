/** Neutral source identity and typed-property contracts, independent of generation and extraction implementations. */
import { createHash } from 'node:crypto';
import { BOUNDS } from './shared';
import { attachmentFormat } from './document-formats';

export type ExtractionStatus = 'ok' | 'partial' | 'empty' | 'failed' | 'unsupported';
export type PropertyType = 'string' | 'number' | 'boolean' | 'date' | 'null' | 'list';
export type Scalar = string | number | boolean | null;
export type TypedProperty = { key: string; valueType: PropertyType; value: Scalar | Scalar[] };
export type Predicate = {
  key: string;
  valueType: PropertyType;
  value: Scalar | Scalar[];
  operator: 'eq' | 'contains';
};

export const hash = (data: Uint8Array | string): string =>
  createHash('sha256').update(data).digest('hex');
export const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export function validVaultRelativePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    Buffer.byteLength(path) <= 1024 &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    !path.startsWith('/') &&
    path
      .split('/')
      .every(
        (segment) =>
          segment !== '' &&
          segment !== '.' &&
          segment !== '..' &&
          !segment.startsWith('.') &&
          !segment.includes(':'),
      )
  );
}
export function validPath(path: unknown): path is string {
  return validVaultRelativePath(path) && path.toLowerCase().endsWith('.md');
}
export function validDocumentPath(path: unknown): path is string {
  return validVaultRelativePath(path) && (validPath(path) || attachmentFormat(path) !== null);
}

function scalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value + 'T');
}
export function validProperty(
  value: unknown,
  predicate = false,
): value is TypedProperty | Predicate {
  if (!validPropertyHeader(value)) return false;
  if (predicate && !['eq', 'contains'].includes(String(value.operator))) return false;
  if (!predicate && 'operator' in value) return false;
  const v = value.value;
  if (value.valueType === 'list') {
    if (predicate && value.operator === 'contains') return scalar(v);
    return Array.isArray(v) && v.length <= BOUNDS.listItems && v.every(scalar);
  }
  if (predicate && value.operator === 'contains') return false;
  return validScalarPropertyValue(value, v);
}

function validPropertyHeader(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    typeof value.key === 'string' &&
    !!value.key &&
    Buffer.byteLength(value.key, 'utf8') <= BOUNDS.propertyBytes &&
    ['string', 'number', 'boolean', 'date', 'null', 'list'].includes(String(value.valueType))
  );
}
function validScalarPropertyValue(value: Record<string, unknown>, v: unknown): boolean {
  return (
    (value.valueType === 'null' && v === null) ||
    (value.valueType === 'string' && typeof v === 'string') ||
    (value.valueType === 'boolean' && typeof v === 'boolean') ||
    (value.valueType === 'number' && typeof v === 'number' && Number.isFinite(v)) ||
    (value.valueType === 'date' && typeof v === 'string' && validDate(v))
  );
}
