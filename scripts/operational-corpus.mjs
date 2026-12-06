#!/usr/bin/env node
/** Privacy-safe local operational corpus tooling.
 *
 * Inventory never emits source paths, file names or content. wait-ready uses the
 * bounded Assistant CLI adapter and emits only aggregate index/coverage state.
 */
import { lstat, opendir } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { invoke, parseArgs as parseAssistantArgs } from './oks-assistant-cli.mjs';

const SCHEMA = 'oks-p15-operational-metrics-v1';
const FORMATS = Object.freeze([
  'markdown',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'archimate',
  'csv',
  'txt',
]);
const EXTENSIONS = Object.freeze({
  md: 'markdown',
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
  archimate: 'archimate',
  csv: 'csv',
  txt: 'txt',
});
const MAX_ENTRIES = 16384,
  MAX_DEPTH = 16,
  MAX_EXCLUDES = 128;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (code) => {
  const error = new Error(code);
  error.code = code;
  throw error;
};
const safeRelative = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  Buffer.byteLength(value, 'utf8') <= 1024 &&
  !isAbsolute(value) &&
  !value.includes('\\') &&
  value.split('/').every((part) => part && part !== '.' && part !== '..' && !part.startsWith('.'));
const formatOf = (name) => {
  const at = name.lastIndexOf('.');
  if (at < 1) return null;
  return EXTENSIONS[name.slice(at + 1).toLowerCase()] ?? null;
};
const excluded = (path, roots) =>
  roots.some((root) => path === root || path.startsWith(root + '/'));
const hidden = (path) => path.split('/').some((part) => part.startsWith('.'));

export function parseOperationalArgs(argv) {
  const [operation, ...rest] = argv;
  if (!['inventory', 'wait-ready'].includes(operation)) fail('INVALID_REQUEST');
  const repeated = { exclude: [] },
    single = {};
  for (let i = 0; i < rest.length; i += 2) {
    const raw = rest[i],
      value = rest[i + 1];
    if (!raw?.startsWith('--') || value === undefined) fail('INVALID_REQUEST');
    const key = raw.slice(2);
    if (key === 'exclude') {
      if (repeated.exclude.length >= MAX_EXCLUDES || !safeRelative(value)) fail('INVALID_REQUEST');
      repeated.exclude.push(value);
    } else if (
      ['vault-path', 'vault', 'timeout-ms', 'poll-ms'].includes(key) &&
      single[key] === undefined
    )
      single[key] = value;
    else fail('INVALID_REQUEST');
  }
  if (operation === 'inventory') {
    if (
      typeof single['vault-path'] !== 'string' ||
      !isAbsolute(single['vault-path']) ||
      single.vault !== undefined ||
      single['timeout-ms'] !== undefined ||
      single['poll-ms'] !== undefined
    )
      fail('INVALID_REQUEST');
    return {
      operation,
      vaultPath: resolve(single['vault-path']),
      excludes: [...new Set(repeated.exclude)].sort(),
    };
  }
  if (
    repeated.exclude.length ||
    single['vault-path'] !== undefined ||
    typeof single.vault !== 'string' ||
    single.vault.length < 1
  )
    fail('INVALID_REQUEST');
  const integer = (name, fallback, min, max) => {
    const raw = single[name];
    if (raw === undefined) return fallback;
    if (!/^[0-9]+$/u.test(raw)) fail('INVALID_REQUEST');
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) fail('INVALID_REQUEST');
    return n;
  };
  return {
    operation,
    vault: single.vault,
    timeoutMs: integer('timeout-ms', 600000, 1000, 3600000),
    pollMs: integer('poll-ms', 1000, 100, 10000),
  };
}

export async function inventoryVault(root, excludes = []) {
  const stat = await lstat(root).catch(() => fail('INVENTORY_UNAVAILABLE'));
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('INVENTORY_UNAVAILABLE');
  const formats = Object.fromEntries(FORMATS.map((key) => [key, { files: 0, bytes: 0 }]));
  let visited = 0,
    unsupportedFiles = 0,
    excludedEntries = 0,
    hiddenEntries = 0,
    symlinksSkipped = 0;
  const walk = async (dir, rel, depth) => {
    if (depth > MAX_DEPTH) fail('INVENTORY_LIMIT');
    const handle = await opendir(dir);
    try {
      while (true) {
        const entry = await handle.read();
        if (!entry) break;
        if (++visited > MAX_ENTRIES) fail('INVENTORY_LIMIT');
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (hidden(childRel)) {
          hiddenEntries++;
          continue;
        }
        if (excluded(childRel, excludes)) {
          excludedEntries++;
          continue;
        }
        const child = resolve(dir, entry.name);
        const within = relative(root, child);
        if (within.startsWith('..' + sep) || isAbsolute(within)) fail('INVENTORY_UNAVAILABLE');
        const childStat = await lstat(child);
        if (childStat.isSymbolicLink()) {
          symlinksSkipped++;
          continue;
        }
        if (childStat.isDirectory()) {
          await walk(child, childRel, depth + 1);
          continue;
        }
        if (!childStat.isFile()) {
          unsupportedFiles++;
          continue;
        }
        const format = formatOf(entry.name);
        if (!format) {
          unsupportedFiles++;
          continue;
        }
        formats[format].files++;
        formats[format].bytes += childStat.size;
      }
    } finally {
      await handle.close();
    }
  };
  await walk(root, '', 0);
  return {
    schema: SCHEMA,
    ok: true,
    formats,
    supportedSources: FORMATS.reduce((n, k) => n + formats[k].files, 0),
    supportedBytes: FORMATS.reduce((n, k) => n + formats[k].bytes, 0),
    unsupportedFiles,
    excludedEntries,
    hiddenEntries,
    symlinksSkipped,
  };
}

const safeStatus = (value) => ({
  status: value.status,
  generationId: typeof value.generationId === 'string' ? value.generationId : null,
  sources: Number.isSafeInteger(value.sources) ? value.sources : 0,
  records: Number.isSafeInteger(value.records) ? value.records : 0,
  busy: value.busy === true,
  error: typeof value.error === 'string' ? value.error : null,
  ...(value.attachmentCoverage && typeof value.attachmentCoverage === 'object'
    ? { attachmentCoverage: value.attachmentCoverage }
    : {}),
});
export async function waitReady(vault, timeoutMs, pollMs) {
  const started = performance.now();
  const deadline = started + timeoutMs;
  const elapsed = () => Math.round(performance.now() - started);
  const args = parseAssistantArgs(['status', '--vault', vault]);
  let last = null;
  while (performance.now() < deadline) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) break;
    let result;
    try {
      ({ result } = await invoke(args, remaining));
    } catch (error) {
      if (error.message !== 'CLI_TIMEOUT' || performance.now() < deadline) throw error;
      break;
    }
    if (performance.now() >= deadline) break;
    if (!result.ok) return { schema: SCHEMA, ok: false, error: result.error, elapsedMs: elapsed() };
    last = safeStatus(result.value);
    if (!last.busy && ['ready', 'degraded', 'failed', 'unavailable'].includes(last.status))
      return {
        schema: SCHEMA,
        ok: ['ready', 'degraded'].includes(last.status),
        ...last,
        elapsedMs: elapsed(),
      };
    const untilNext = Math.min(pollMs, Math.ceil(deadline - performance.now()));
    if (untilNext > 0) await sleep(untilNext);
  }
  return {
    schema: SCHEMA,
    ok: false,
    ...(last ?? {}),
    error: 'READINESS_TIMEOUT',
    elapsedMs: elapsed(),
  };
}

async function main() {
  try {
    const args = parseOperationalArgs(process.argv.slice(2));
    const result =
      args.operation === 'inventory'
        ? await inventoryVault(args.vaultPath, args.excludes)
        : await waitReady(args.vault, args.timeoutMs, args.pollMs);
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = !result.ok ? 4 : result.status === 'degraded' ? 6 : 0;
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]{2,63}$/u.test(error?.code ?? error?.message)
      ? (error.code ?? error.message)
      : 'INVENTORY_UNAVAILABLE';
    process.stdout.write(JSON.stringify({ schema: SCHEMA, ok: false, error: code }) + '\n');
    process.exitCode = 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
