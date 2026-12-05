import {
  StandaloneError,
  validateRequest,
  validProperty,
  isRecord,
  type Predicate,
  type SearchRequest,
} from '../standalone/contracts';
import {
  parseScopeSelector,
  type ScopedSearch,
  type ScopeSelector,
} from '../standalone/chat-scope';

function countSearchScope(value: SearchRequest, count: (v: unknown) => void): void {
  for (const path of value.scope ?? []) count(path);
  for (const folder of value.folders ?? []) count(folder);
  for (const format of value.formats ?? []) count(format);
  if (value.range) {
    count(value.range.sourceId);
    count(value.range.sourceSha256);
    for (const offset of [
      value.range.byteStart,
      value.range.byteEnd,
      value.range.charStart,
      value.range.charEnd,
    ])
      count(offset);
  }
  if (value.metadata?.tag !== undefined) count(value.metadata.tag);
  if (value.metadata?.linkTarget !== undefined) count(value.metadata.linkTarget);
}

export function parseSearch(value: unknown): SearchRequest {
  validateRequest(value);
  // Nested predicates also reject unknown keys and oversized serialized values.
  let bytes = Buffer.byteLength(value.query);
  const count = (v: unknown): void => {
    bytes += typeof v === 'string' ? Buffer.byteLength(v) : 32;
    if (bytes > 16384) throw new StandaloneError('INVALID_REQUEST');
  };
  countSearchScope(value, count);
  if (
    typeof value.requestedMode !== 'string' ||
    value.predicates?.some(
      (p) =>
        typeof p.valueType !== 'string' ||
        typeof p.operator !== 'string' ||
        Object.keys(p).some((k) => !['key', 'valueType', 'value', 'operator'].includes(k)),
    )
  )
    throw new StandaloneError('INVALID_REQUEST');
  for (const p of value.predicates ?? []) {
    count(p.key);
    if (Array.isArray(p.value)) p.value.forEach(count);
    else count(p.value);
  }
  return structuredClone(value);
}
export function propertyInput(
  key: string,
  valueType: string,
  operator: string,
  raw: string,
): Predicate {
  if (Buffer.byteLength(raw) > 4096) throw new StandaloneError('INVALID_REQUEST');
  let value: unknown;
  try {
    value = valueType === 'string' || valueType === 'date' ? raw : JSON.parse(raw);
  } catch {
    throw new StandaloneError('INVALID_REQUEST');
  }
  const predicate = { key, valueType, operator, value };
  if (!validProperty(predicate, true)) throw new StandaloneError('INVALID_REQUEST');
  return predicate as Predicate;
}
export function parseScopedRequest(
  selector: unknown,
  input: unknown,
): { request: ScopedSearch; selection: ScopeSelector } {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['requestId', 'query', 'limit', 'matchMode'].includes(key))
  )
    throw new StandaloneError('INVALID_REQUEST');
  const parsed = parseSearch({
    protocolVersion: 2,
    requestId: input.requestId,
    query: input.query,
    requestedMode: 'lexical',
    limit: input.limit,
    ...(input.matchMode === undefined ? {} : { matchMode: input.matchMode }),
  });
  const request = {
    requestId: parsed.requestId,
    query: parsed.query,
    limit: parsed.limit,
    matchMode: parsed.matchMode,
  };
  return { request, selection: parseScopeSelector(selector) };
}
