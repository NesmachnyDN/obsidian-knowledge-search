/** External assistant CLI acceptance, exclusively in the existing isolated host. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
const { repo, tmp, cli, OKS_P1_NATIVE_TEST } = process.env;
assert(OKS_P1_NATIVE_TEST === '1' && repo && tmp && cli, 'SYNTHETIC_ONLY');
const vault = join(tmp, 'vault');
const adapter = join(repo, 'scripts/oks-assistant-cli.mjs');
const env = { ...process.env, OBSIDIAN_CLI: cli };
let calls = 0;
function run(operation, args = [], expected = [0, 6]) {
  const start = performance.now();
  const result = spawnSync(process.execPath, [adapter, operation, '--vault', 'oks04a', ...args], {
    env,
    encoding: 'utf8',
    timeout: 33000,
    maxBuffer: 132000,
  });
  calls++;
  assert(
    expected.includes(result.status),
    'CLI_EXIT_' + result.status + '_' + (result.stdout?.slice(0, 100) ?? ''),
  );
  const envelope = JSON.parse(result.stdout);
  return {
    envelope,
    ms: performance.now() - start,
    bytes: Buffer.byteLength(result.stdout),
    exit: result.status,
  };
}
const search = (query, args = [], expected) => run('search', ['--query', query, ...args], expected);
const ids = (result) =>
  [...new Set(result.envelope.value.response.hits.map((hit) => hit.sourceId))].sort();
// Native IO_FAILURE can occur when a file disappears between list and versionHints.
// Only evidence-free failures during explicit mutations are admitted; recovery is mandatory.
const transientCodes = new Set([
  'SUPERSEDED',
  'SOURCE_STALE',
  'SOURCE_CHANGED',
  'INDEX_UNAVAILABLE',
  'SEARCH_SCOPE_INVALID',
  'SEARCH_SCOPE_RESTRICTED',
  'SCOPE_CHANGED',
  'RECONCILING',
  'LIFECYCLE_INVALID',
  'CANCELLED',
  'BUSY',
  'INDEX_PUBLICATION_UNCERTAIN',
  'IO_FAILURE',
]);
function transitionSearch(query, args = []) {
  const r = search(query, args, [0, 5, 6]);
  if (r.exit === 5) {
    const response = r.envelope.value?.response;
    assert(
      transientCodes.has(response?.error ?? r.envelope.error),
      'UNEXPECTED_TRANSITION_ERROR_' + (response?.error ?? r.envelope.error),
    );
    if (r.envelope.ok)
      assert(
        response.status === 'failed' &&
          response.executedMode === 'none' &&
          response.hits.length === 0,
        'FAILED_WITH_EVIDENCE',
      );
  }
  return r;
}
const transitionIds = (r) => (r.exit === 5 ? [] : ids(r));
function evalHost(code) {
  const child = spawnSync(cli, ['vault=oks04a', 'eval', 'code=' + code], {
    env,
    encoding: 'utf8',
    timeout: 12000,
  });
  assert.equal(child.status, 0, 'HOST_EVAL');
  const raw = child.stdout.trim();
  return JSON.parse(raw.startsWith('=> ') ? raw.slice(3) : raw);
}
const status = run('status');
assert(
  status.envelope.ok && ['ready', 'degraded'].includes(status.envelope.value.status),
  'STATUS',
);
assert.equal(status.envelope.value.attachmentCoverage.ocr, 'unavailable');
const first = search('CIRCUIT-440', ['--limit', '50']);
const expected = [
  'b11.pdf',
  'b12.docx',
  'book.xlsx',
  'deck.pptx',
  'm11.md',
  'model.archimate',
  'notes.txt',
  'table.csv',
];
assert.deepEqual(ids(first), expected, 'MIXED_EIGHT_FORMATS');
const value = first.envelope.value;
assert.equal(value.response.executedMode, 'lexical');
assert.equal(value.output.returnedSources, 8);
assert(
  value.response.hits.every(
    (hit) =>
      hit.sourceLocators.length &&
      /^[a-f0-9]{64}$/.test(hit.sourceSha256) &&
      hit.originalExcerpt.includes('CIRCUIT-440'),
  ),
);
const warm = search('CIRCUIT-440', ['--limit', '50']);
assert.deepEqual(warm.envelope.value.response, first.envelope.value.response, 'DETERMINISTIC');
const direct = evalHost(
  '(async()=>JSON.stringify(await app.plugins.plugins["oks-synthetic-evidence"].api.request(' +
    JSON.stringify({ apiVersion: 1, operation: 'search', request: value.request }) +
    ')))()',
);
assert(direct.ok, 'DIRECT_API');
assert.deepEqual(direct.value, value.response, 'API_PARITY');
const pdf = search('АРХИВ-442', [
  '--format',
  'pdf',
  '--where',
  'project:string:eq:synthetic',
  '--where',
  'status:string:eq:current',
]);
assert.deepEqual(ids(pdf), ['b11.pdf']);
const ph = pdf.envelope.value.response.hits[0];
assert(
  ph.sourceLocators[0].locations.some((item) => item.page === 2) &&
    ph.linkedCards.some((card) => card.sourceId === 'card.md'),
  'PDF_CARD_LOCATOR',
);
assert.deepEqual(
  ids(search('АРХИВ-442', ['--scope', 'b11.pdf', '--where', 'project:string:eq:synthetic'])),
  [],
  'NO_OUTSIDE_CARD',
);
assert.deepEqual(
  ids(
    search('ARCH-CLI-921', [
      '--where',
      'project:string:eq:synthetic',
      '--where',
      'status:string:eq:current',
      '--where',
      'priority:number:eq:7',
    ]),
  ),
  ['current/decision.md'],
);
assert.deepEqual(ids(search('ARCH-CLI-921', ['--folder', 'historical', '--match', 'terms'])), [
  'historical/decision.md',
]);
assert.deepEqual(
  ids(search('ARCH-CLI-921', ['--folder', 'current', '--scope', 'other/decision.md'])),
  [],
);
assert.deepEqual(ids(search('ARCH-CLI-921', ['--where', 'priority:string:eq:7'])), [
  'other/decision.md',
]);
assert.deepEqual(ids(search('ARCH-CLI-UNSUPPORTED')), []);
assert.deepEqual(ids(search('ABSENT-CLI-999')), []);
assert.equal(search('x', ['--format', 'xyz'], [2]).envelope.error, 'INVALID_REQUEST');
assert.equal(search('x', ['--limit', '51'], [2]).envelope.error, 'INVALID_REQUEST');
const small = search('CIRCUIT-440', ['--limit', '50', '--max-bytes', '4096'], [0, 6]);
assert(small.bytes <= 4096 && small.envelope.value.output.omittedHits > 0, 'OUTPUT_BUDGET');
assert.equal(small.exit, 6);
assert(
  small.envelope.value.output.returnedHits + small.envelope.value.output.omittedHits ===
    value.response.hits.length,
  'OUTPUT_COUNTS',
);

const path = join(vault, 'current', 'assistant-lifecycle.md');
const renamed = join(vault, 'current', 'assistant-renamed.md');
const eventually = (query, expectedPath, timeoutMs = 14000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = transitionSearch(query);
    if (r.exit !== 5 && ids(r).includes(expectedPath)) return r;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
  }
  assert.fail('LIFECYCLE_NOT_READY');
};
writeFileSync(path, 'CLI-FRESH-100 ' + 'x'.repeat(800) + '\n');
eventually('CLI-FRESH-100', 'current/assistant-lifecycle.md');
const clipped = search('CLI-FRESH-100', ['--max-excerpt-bytes', '128'], [6]);
assert.equal(clipped.envelope.value.output.excerptOmissions, 1);
assert.deepEqual(ids(clipped), []);
writeFileSync(path, 'CLI-FRESH-200\n');
assert.deepEqual(transitionIds(transitionSearch('CLI-FRESH-100')), [], 'STALE_MODIFY');
eventually('CLI-FRESH-200', 'current/assistant-lifecycle.md');
renameSync(path, renamed);
assert(
  !transitionIds(transitionSearch('CLI-FRESH-200')).includes('current/assistant-lifecycle.md'),
  'STALE_RENAME',
);
eventually('CLI-FRESH-200', 'current/assistant-renamed.md');
unlinkSync(renamed);
assert.deepEqual(transitionIds(transitionSearch('CLI-FRESH-200')), [], 'STALE_DELETE');
evalHost(
  '(async()=>{await app.vault.setConfig("userIgnoreFilters",["hidden.pdf","other/decision.md"]);return JSON.stringify(true)})()',
);
assert.deepEqual(
  transitionIds(transitionSearch('ARCH-CLI-921', ['--folder', 'other'])),
  [],
  'SCOPE_CHANGED',
);
// A hard-scope change retires an incompatible persisted generation; rebuilding
// the admitted document profile may take longer than a single Markdown update.
eventually('ARCH-CLI-921', 'current/decision.md', 90000);
assert.deepEqual(ids(search('ARCH-CLI-921', ['--folder', 'other'])), [], 'SCOPE_RECOVERY');
assert.deepEqual(ids(search('CLI-FRESH-200')), [], 'DELETE_RECOVERY');
const final = run('status', [], [0, 6]);
assert(final.envelope.ok, 'FINAL_STATUS');
// Disable the document profile only in this disposable Vault, then disable OKS.
evalHost(
  '(async()=>{const p=app.plugins.plugins["oks-synthetic-evidence"];await p.updateSettings({...p.settings,attachments:{...p.settings.attachments,enabled:false}});return JSON.stringify(true)})()',
);
eventually('ARCH-CLI-921', 'current/decision.md', 30000);
const noRuntime = search('CIRCUIT-440', ['--format', 'pdf'], [5]);
assert.equal(noRuntime.envelope.value.response.error, 'CAPABILITY_UNAVAILABLE');
assert.deepEqual(ids(noRuntime), []);
evalHost(
  '(async()=>{const p=app.plugins.plugins["oks-synthetic-evidence"];await p.updateSettings({...p.settings,enabled:false});return JSON.stringify(true)})()',
);
const disabled = run('status', [], [5]);
assert(
  disabled.envelope.ok &&
    disabled.envelope.value.status === 'unavailable' &&
    !disabled.envelope.value.enabled,
  'DISABLED_STATUS',
);
const disabledSearch = search('ARCH-CLI-921', [], [5]);
assert(
  !disabledSearch.envelope.ok && disabledSearch.envelope.error === 'DISABLED',
  'DISABLED_SEARCH',
);
console.log(
  'OBSIDIAN_P1_ASSISTANT_CLI_PASS: ' +
    JSON.stringify({
      mixedSources: 8,
      judgmentSources: 8,
      firstMs: Math.round(first.ms),
      warmMs: Math.round(warm.ms),
      jsonBytes: first.bytes,
      calls,
      apiParity: true,
      bounded: true,
      typedFilters: true,
      staleSuppression: true,
      hardScope: true,
      generationStable:
        first.envelope.value.response.indexGenerationId ===
        warm.envelope.value.response.indexGenerationId,
    }),
);
