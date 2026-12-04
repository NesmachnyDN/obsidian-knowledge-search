import { safeCode } from './status';

export type ApiError = { apiVersion: 1; ok: false; error: string };
export type ApiResult<T> = { apiVersion: 1; ok: true; value: T } | ApiError;
export const failure = (error: string): ApiError => ({
  apiVersion: 1,
  ok: false,
  error: safeCode(error)!,
});
const CHAT_FAILURE_CODES = new Set([
  'DISABLED',
  'CONFIG_INVALID',
  'NOT_READY',
  'BUSY',
  'ENDPOINT_DENIED',
  'DISCLOSURE_DENIED',
  'MODEL_MISMATCH',
  'LIMIT_EXCEEDED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'TIMEOUT',
  'CANCELLED',
  'NETWORK',
  'SERVER_ERROR',
  'INVALID_RESPONSE',
  'SOURCE_STALE',
  'INSUFFICIENT_EVIDENCE',
  'NAVIGATION_REJECTED',
]);
export const chatFailure = (error: string): ApiError => ({
  apiVersion: 1,
  ok: false,
  error: CHAT_FAILURE_CODES.has(error) ? error : 'INTERNAL_FAILURE',
});
