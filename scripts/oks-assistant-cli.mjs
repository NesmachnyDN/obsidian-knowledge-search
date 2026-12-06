#!/usr/bin/env node
// Trusted local adapter to the fixed, read-only OKS API. No file reader or listener.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const run = promisify(execFile);
const MAX_BYTES = 131072;
const MAX_INPUT_BYTES = 16384;
const MAX_HOST_DIAGNOSTIC_BYTES = 16384;
const MAX_TRANSPORT_BYTES = MAX_BYTES + 64 + MAX_HOST_DIAGNOSTIC_BYTES;
const HOST_COMMAND_PREFIX = 'Received CLI command ';
const TIMEOUT_MS = 30000;
const FORMATS = ['markdown', 'pdf', 'docx', 'xlsx', 'pptx', 'archimate', 'csv', 'txt'];
const REPEATED = { scope: 'scope', folder: 'folders', format: 'formats', where: 'predicates' };
const OPTIONS = ['vault', 'query', 'limit', 'match', 'max-bytes', 'max-excerpt-bytes'];
const ERRORS = new Set([
  'INVALID_REQUEST',
  'API_VERSION_UNSUPPORTED',
  'DISABLED',
  'INDEX_UNAVAILABLE',
  'INITIALIZATION_FAILED',
  'SUPERSEDED',
  'INTERNAL_FAILURE',
  'OUTPUT_LIMIT',
  'CAPABILITY_UNAVAILABLE',
  'CLI_UNAVAILABLE',
  'CLI_TIMEOUT',
  'TRANSPORT_OUTPUT_LIMIT',
  'INVALID_RESPONSE',
]);
const fail = (code) => {
  throw new Error(code);
};
const size = (value) => Buffer.byteLength(value, 'utf8');
const validPath = (value) =>
  typeof value === 'string' &&
  size(value) <= 1024 &&
  value.length > 0 &&
  !/[\\:\0]/u.test(value) &&
  !value.startsWith('/') &&
  value.split('/').every((part) => part && !part.startsWith('.'));
const validVault = (value) =>
  typeof value === 'string' &&
  size(value) <= 256 &&
  value.trim() === value &&
  value.length > 0 &&
  !/[\x00-\x1f\x7f/\\]/u.test(value) &&
  value !== '.' &&
  value !== '..';
const integer = (raw, fallback, minimum, maximum) => {
  if (raw === undefined) return fallback;
  if (!/^[0-9]+$/u.test(raw)) fail('INVALID_REQUEST');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) fail('INVALID_REQUEST');
  return value;
};
function predicate(raw) {
  const [key, valueType, operator, ...parts] = raw.split(':');
  if (
    !key ||
    size(key) > 128 ||
    !parts.length ||
    !['string', 'number', 'boolean', 'date', 'null', 'list'].includes(valueType) ||
    !['eq', 'contains'].includes(operator)
  )
    fail('INVALID_REQUEST');
  const text = parts.join(':');
  let value;
  try {
    value = valueType === 'string' || valueType === 'date' ? text : JSON.parse(text);
  } catch {
    fail('INVALID_REQUEST');
  }
  return { key, valueType, operator, value };
}
export function parseArgs(argv) {
  const [operation, ...rest] = argv;
  if (
    !['status', 'search'].includes(operation) ||
    rest.length > 2048 ||
    size(JSON.stringify(rest)) > MAX_INPUT_BYTES
  )
    fail('INVALID_REQUEST');
  const values = { operation, scope: [], folders: [], formats: [], predicates: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const option = rest[i],
      value = rest[i + 1];
    if (!option?.startsWith('--') || value === undefined) fail('INVALID_REQUEST');
    const name = option.slice(2);
    if (Object.hasOwn(REPEATED, name)) values[REPEATED[name]].push(value);
    else if (OPTIONS.includes(name) && !Object.hasOwn(values, name)) values[name] = value;
    else fail('INVALID_REQUEST');
  }
  if (!validVault(values.vault)) fail('INVALID_REQUEST');
  if (operation === 'status') {
    if (
      Object.keys(values).length !== 6 ||
      Object.values(REPEATED).some((key) => values[key].length)
    )
      fail('INVALID_REQUEST');
    return values;
  }
  if (
    typeof values.query !== 'string' ||
    size(values.query) > 512 ||
    values.query.includes('\0') ||
    (!values.query.trim() && (values.query !== '' || !values.predicates.length)) ||
    values.scope.length > 512 ||
    values.folders.length > 512 ||
    values.predicates.length > 32 ||
    values.scope.some((path) => !validPath(path)) ||
    values.folders.some((path) => !validPath(path)) ||
    values.formats.some((format) => !FORMATS.includes(format)) ||
    [values.scope, values.folders, values.formats].some(
      (list) => new Set(list).size !== list.length,
    )
  )
    fail('INVALID_REQUEST');
  return values;
}
export function requestFor(values) {
  if (values.operation === 'status') return { apiVersion: 1, operation: 'status' };
  const matchMode = values.match ?? 'literal';
  if (!['literal', 'terms'].includes(matchMode)) fail('INVALID_REQUEST');
  const request = {
    protocolVersion: 2,
    requestId: '',
    query: values.query,
    requestedMode: 'lexical',
    matchMode,
    limit: integer(values.limit, 10, 1, 50),
  };
  if (values.scope.length) request.scope = values.scope;
  if (values.folders.length) request.folders = values.folders;
  if (values.formats.length) request.formats = values.formats;
  if (values.predicates.length) request.predicates = values.predicates.map(predicate);
  request.requestId =
    'cli-' + createHash('sha256').update(JSON.stringify(request)).digest('hex').slice(0, 40);
  const output = {
    maxBytes: integer(values['max-bytes'], MAX_BYTES, 4096, MAX_BYTES),
    maxExcerptBytes: integer(values['max-excerpt-bytes'], 4096, 128, 65536),
  };
  const envelope = { apiVersion: 1, operation: 'assistant-search', request, output };
  if (size(JSON.stringify(envelope)) > MAX_INPUT_BYTES) fail('INVALID_REQUEST');
  return envelope;
}
export function cliArguments(vault, request) {
  // Encode as JSON string data rather than interpolating a query into code.
  const data = JSON.stringify(JSON.stringify(request));
  const code = `(async()=>JSON.stringify(await app.plugins.plugins["oks-synthetic-evidence"]?.api?.request(JSON.parse(${data}))??{apiVersion:1,ok:false,error:"DISABLED"}))()`;
  return [`vault=${vault}`, 'eval', `code=${code}`];
}
export function decode(stdout, request) {
  if (size(stdout) > MAX_TRANSPORT_BYTES) fail('TRANSPORT_OUTPUT_LIMIT');
  let text = stdout.trim();
  // Concurrent Obsidian CLI invocations can echo other eval commands to stdout.
  // Accept only bounded, recognized host command echoes before one final result.
  // Echoed arguments are never evaluated, returned, or logged by this adapter.
  if (text.startsWith(HOST_COMMAND_PREFIX)) {
    const lines = text.split(/\r?\n/u);
    const result = lines.pop();
    if (!result?.startsWith('=> ') || !lines.length) fail('INVALID_RESPONSE');
    if (size(lines.join('\n')) > MAX_HOST_DIAGNOSTIC_BYTES) fail('TRANSPORT_OUTPUT_LIMIT');
    for (const line of lines) {
      if (!line.startsWith(HOST_COMMAND_PREFIX)) fail('INVALID_RESPONSE');
      let args;
      try {
        args = JSON.parse(line.slice(HOST_COMMAND_PREFIX.length));
      } catch {
        fail('INVALID_RESPONSE');
      }
      if (
        !Array.isArray(args) ||
        args.length !== 2 ||
        args[0] !== 'eval' ||
        typeof args[1] !== 'string' ||
        !args[1].startsWith('code=')
      )
        fail('INVALID_RESPONSE');
    }
    text = result;
  } else if (size(stdout) > MAX_BYTES + 64) fail('TRANSPORT_OUTPUT_LIMIT');
  if (size(text) > MAX_BYTES + 64) fail('TRANSPORT_OUTPUT_LIMIT');
  let envelope;
  // The trusted eval expression emits compact JSON.stringify output. Requiring
  // an exact round trip rejects duplicate members (including escaped aliases),
  // noncanonical numbers and malformed/ambiguous frames without a second parser.
  const payload = text.startsWith('=> ') ? text.slice(3) : text;
  try {
    envelope = JSON.parse(payload);
    if (JSON.stringify(envelope) !== payload) fail('INVALID_RESPONSE');
  } catch {
    fail('INVALID_RESPONSE');
  }
  if (!envelope || envelope.apiVersion !== 1 || typeof envelope.ok !== 'boolean')
    fail('INVALID_RESPONSE');
  if (!envelope.ok)
    return {
      apiVersion: 1,
      ok: false,
      error:
        typeof envelope.error === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(envelope.error)
          ? envelope.error
          : 'INTERNAL_FAILURE',
    };
  if (!envelope.value || typeof envelope.value !== 'object') fail('INVALID_RESPONSE');
  if (request.operation === 'assistant-search') {
    if (
      envelope.value.assistantVersion !== 1 ||
      envelope.value.response?.requestId !== request.request.requestId ||
      !envelope.value.output ||
      !Number.isSafeInteger(envelope.value.output.omittedHits) ||
      !Array.isArray(envelope.value.response?.hits) ||
      !['ok', 'degraded', 'failed'].includes(envelope.value.response.status) ||
      size(JSON.stringify(envelope) + '\n') > request.output.maxBytes
    )
      fail('INVALID_RESPONSE');
  } else if (
    !['initializing', 'ready', 'degraded', 'failed', 'unavailable'].includes(envelope.value.status)
  )
    fail('INVALID_RESPONSE');
  return envelope;
}
export function exitCode(result, request) {
  if (!result.ok)
    return result.error === 'CLI_UNAVAILABLE' || result.error === 'CLI_TIMEOUT' ? 3 : 5;
  if (request.operation === 'status')
    return result.value.status === 'ready' && !result.value.busy
      ? 0
      : ['ready', 'degraded'].includes(result.value.status)
        ? 6
        : 5;
  if (result.value.response.status === 'failed') return 5;
  return result.value.response.status === 'degraded' || result.value.output.omittedHits > 0 ? 6 : 0;
}
export async function invoke(values, timeoutMs = TIMEOUT_MS) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) fail('INVALID_REQUEST');
  const request = requestFor(values);
  const executable = process.env.OBSIDIAN_CLI ?? 'obsidian';
  let stdout;
  try {
    ({ stdout } = await run(executable, cliArguments(values.vault, request), {
      timeout: Math.min(timeoutMs, TIMEOUT_MS),
      maxBuffer: MAX_TRANSPORT_BYTES,
      encoding: 'utf8',
      killSignal: 'SIGKILL',
    }));
  } catch (error) {
    fail(
      error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        ? 'TRANSPORT_OUTPUT_LIMIT'
        : error.killed
          ? 'CLI_TIMEOUT'
          : 'CLI_UNAVAILABLE',
    );
  }
  return { result: decode(stdout, request), request };
}
async function main() {
  try {
    const values = parseArgs(process.argv.slice(2));
    const { result, request } = await invoke(values);
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = exitCode(result, request);
  } catch (error) {
    const code = ERRORS.has(error.message) ? error.message : 'INTERNAL_FAILURE';
    process.stdout.write(JSON.stringify({ apiVersion: 1, ok: false, error: code }) + '\n');
    process.exitCode =
      code === 'INVALID_REQUEST' ? 2 : code === 'CLI_TIMEOUT' || code === 'CLI_UNAVAILABLE' ? 3 : 4;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
