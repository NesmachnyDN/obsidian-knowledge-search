import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assistantResponse, parseAssistantOutput } from '../plugin/src/search/assistant-response';
import { parseSearch, SearchController, StandaloneApi } from '../plugin/src/search/controller';
import { statusSnapshot } from '../plugin/src/search/status';
import type { EvidenceHit, SearchResponse } from '../plugin/src/standalone/contracts';

const cli = resolve('scripts/oks-assistant-cli.mjs');
const adapter = () => import(pathToFileURL(cli).href);
const id = 'a'.repeat(64),
  gen = 'b'.repeat(64);
const request = parseSearch({
  protocolVersion: 2,
  requestId: 'synthetic-cli',
  requestedMode: 'lexical',
  query: 'ARCH-CLI',
  limit: 10,
});
const hit = (sourceId: string, excerpt: string, rank = 1): EvidenceHit => ({
  sourceId,
  sourceSha256: id,
  originalExcerpt: excerpt,
  sourceLocators: [
    {
      locatorKind: 'markdown',
      sourceVersion: id,
      blockOrder: 0,
      byteStart: 0,
      byteEnd: excerpt.length,
      charStart: 0,
      charEnd: excerpt.length,
      lineStart: 1,
      lineEnd: 1,
    },
  ],
  rank,
  lexicalRank: rank,
  retrievalMode: 'lexical',
  indexGenerationId: gen,
  score: 1,
  headings: [],
  wikiLinks: [],
  properties: [],
});
const response = (hits: EvidenceHit[]): SearchResponse => ({
  protocolVersion: 2,
  requestId: request.requestId,
  requestedMode: 'lexical',
  executedMode: 'lexical',
  status: 'ok',
  indexGenerationId: gen,
  hits,
  capabilityReadiness: { lexical: 'ready', dense: 'unavailable' },
  error: null,
  staleSourceCount: 0,
});
const state = statusSnapshot(
  {
    status: 'ready',
    generationId: gen,
    sources: 3,
    records: 3,
    busy: false,
    error: null,
    maintenanceWarning: null,
  },
  true,
  false,
  null,
);

test('assistant request preserves typed predicates, exact paths, formats and folder intersections', async () => {
  const a = await adapter(),
    args = [
      'search',
      '--vault',
      'Синтетика',
      '--query',
      'АРХ-921',
      '--format',
      'pdf',
      '--folder',
      'project',
      '--scope',
      'project/card.md',
      '--scope',
      'project/file.pdf',
      '--where',
      'project:string:eq:synthetic',
      '--where',
      'priority:number:eq:7',
    ];
  const first = a.requestFor(a.parseArgs(args)),
    second = a.requestFor(a.parseArgs(args));
  assert.deepEqual(first, second);
  assert.deepEqual(parseSearch(first.request).formats, ['pdf']);
  assert.deepEqual(first.request.folders, ['project']);
  assert.deepEqual(first.request.predicates, [
    { key: 'project', valueType: 'string', operator: 'eq', value: 'synthetic' },
    { key: 'priority', valueType: 'number', operator: 'eq', value: 7 },
  ]);
  const nativeArgs = a.cliArguments('Синтетика', first);
  assert.equal(nativeArgs[0], 'vault=Синтетика');
  assert.equal(nativeArgs[1], 'eval');
  assert.match(nativeArgs[2], /^code=\(async\(\)=>JSON.stringify/);
});
test('canonical selectors reject unknown, duplicate, malformed and empty values', () => {
  for (const formats of [[], ['pdf', 'pdf'], ['xyz'], [null], ['PDF']])
    assert.throws(() => parseSearch({ ...request, formats }));
  for (const folders of [[], ['/root'], ['../root'], ['folder', 'folder'], [null]])
    assert.throws(() => parseSearch({ ...request, folders }));
  assert.deepEqual(
    parseSearch({
      ...request,
      formats: ['markdown', 'pdf', 'docx', 'xlsx', 'pptx', 'archimate', 'csv', 'txt'],
    }).formats?.length,
    8,
  );
});
test('bounded projection omits whole evidence, preserves authentic ranks and counts every omission', () => {
  const original = response([
    hit('a.md', 'x'.repeat(250), 1),
    hit('b.md', 'ARCH-CLI', 2),
    hit('c.md', 'ARCH-CLI', 3),
  ]);
  const result = assistantResponse(request, original, state, {
    maxBytes: 4096,
    maxExcerptBytes: 128,
  });
  assert.deepEqual(result.response.hits, original.hits.slice(1));
  assert.equal(result.output.excerptOmissions, 1);
  assert.equal(result.output.omittedHits, 1);
  assert.equal(result.output.returnedSources, 2);
  assert.equal(result.output.byteOmissions, 0);
  assert.equal(original.hits.length, 3);
  assert.equal(result.response.hits[0]?.rank, 2);
  assert(
    Buffer.byteLength(JSON.stringify({ apiVersion: 1, ok: true, value: result }) + '\n') <= 4096,
  );
  const larger = response(
    Array.from({ length: 10 }, (_, i) => hit('a' + i + '.md', 'x'.repeat(1024), i + 1)),
  );
  const limited = assistantResponse(request, larger, state, {
    maxBytes: 4096,
    maxExcerptBytes: 4096,
  });
  assert(limited.output.byteOmissions > 0);
  assert(limited.output.limitReached);
  assert.equal(limited.output.returnedHits + limited.output.omittedHits, 10);
  assert(
    Buffer.byteLength(JSON.stringify({ apiVersion: 1, ok: true, value: limited }) + '\n') <= 4096,
  );
  assert.throws(() => parseAssistantOutput({ maxBytes: 4095, maxExcerptBytes: 128 }));
  assert.throws(() => parseAssistantOutput({ maxBytes: 4096, maxExcerptBytes: 127 }));
});
test('CLI validates actual host framing and distinguishes native degraded, failed and projection omissions', async () => {
  const a = await adapter(),
    req = a.requestFor(a.parseArgs(['search', '--vault', 'synthetic', '--query', 'ARCH-CLI']));
  const wrap = (r: SearchResponse) => ({
    apiVersion: 1,
    ok: true,
    value: assistantResponse(
      req.request,
      { ...r, requestId: req.request.requestId },
      state,
      req.output,
    ),
  });
  const ok = wrap(response([hit('a.md', 'ARCH-CLI')]));
  assert.deepEqual(a.decode('=> ' + JSON.stringify(ok) + '\n', req), ok);
  assert.equal(a.exitCode(ok, req), 0);
  const degraded = wrap({ ...response([]), status: 'degraded', error: 'SOURCE_STALE' });
  assert.equal(a.exitCode(degraded, req), 6);
  const failed = wrap({
    ...response([]),
    status: 'failed',
    executedMode: 'none',
    error: 'INDEX_UNAVAILABLE',
  });
  assert.equal(a.exitCode(failed, req), 5);
  assert.throws(() => a.decode('private diagnostic\n' + JSON.stringify(ok), req));
  assert.throws(() => a.decode(JSON.stringify({ apiVersion: 1, ok: true, value: {} }), req));
  assert.throws(() => a.parseArgs(['search', '--vault', '../private', '--query', 'x']));
});
test('CLI accepts bounded Obsidian eval echoes before exactly one framed response', async () => {
  const a = await adapter(),
    req = a.requestFor(a.parseArgs(['search', '--vault', 'synthetic', '--query', 'ARCH-CLI']));
  const ok = {
    apiVersion: 1,
    ok: true,
    value: assistantResponse(
      req.request,
      { ...response([hit('a.md', 'ARCH-CLI')]), requestId: req.request.requestId },
      state,
      req.output,
    ),
  };
  const frame = '=> ' + JSON.stringify(ok),
    echo = 'Received CLI command ' + JSON.stringify(['eval', 'code=synthetic-private-diagnostic']);
  assert.deepEqual(a.decode(echo + '\n' + echo + '\n' + frame + '\n', req), ok);
  assert.deepEqual(a.decode(echo + '\r\n' + frame + '\r\n', req), ok);
  assert.deepEqual(a.decode(JSON.stringify(ok), req), ok);
  for (const invalid of [
    echo + '\n' + JSON.stringify(ok),
    echo + '\n' + frame + '\n' + frame,
    echo + '\nprivate diagnostic\n' + frame,
    'Received CLI command not-json\n' + frame,
    'Received CLI command ' + JSON.stringify(['open', 'file=private']) + '\n' + frame,
    echo + '\n' + frame + '\n' + echo,
    echo +
      '\n=> ' +
      JSON.stringify({
        ...ok,
        value: { ...ok.value, response: { ...ok.value.response, requestId: 'different-id' } },
      }),
  ])
    assert.throws(() => a.decode(invalid, req), /INVALID_RESPONSE/);
  assert.throws(
    () =>
      a.decode(
        'Received CLI command ' +
          JSON.stringify(['eval', 'code=' + 'x'.repeat(16384)]) +
          '\n' +
          frame,
        req,
      ),
    /TRANSPORT_OUTPUT_LIMIT/,
  );
});
test('CLI rejects duplicate JSON members at every nesting level in raw and echoed responses', async () => {
  const a = await adapter(),
    req = a.requestFor(a.parseArgs(['search', '--vault', 'synthetic', '--query', 'ARCH-CLI']));
  const ok = {
    apiVersion: 1,
    ok: true,
    value: assistantResponse(
      req.request,
      { ...response([hit('a.md', 'ARCH-CLI')]), requestId: req.request.requestId },
      state,
      req.output,
    ),
  };
  const valid = JSON.stringify(ok),
    echo = 'Received CLI command ' + JSON.stringify(['eval', 'code=synthetic']);
  const frames = [
    valid.replace('"ok":true', '"ok":false,"ok":true'),
    valid.replace('"status":"ok"', '"status":"failed","status":"ok"'),
    valid.replace('"rank":1', '"rank":2,"rank":1'),
    valid.replace('"ok":true', '"\\u006fk":false,"ok":true'),
    valid.replace('"ok":true', '"ok":true,"ok":true'),
  ];
  for (const payload of frames) {
    assert.notEqual(payload, valid);
    for (const frame of [payload, '=> ' + payload, echo + '\n=> ' + payload])
      assert.throws(() => a.decode(frame, req), /INVALID_RESPONSE/);
  }
  const statusReq = a.requestFor(a.parseArgs(['status', '--vault', 'synthetic']));
  const status =
    '{"apiVersion":1,"ok":true,"value":{"status":"failed","status":"ready","busy":false}}';
  for (const frame of [status, echo + '\n=> ' + status])
    assert.throws(() => a.decode(frame, statusReq), /INVALID_RESPONSE/);
  assert.deepEqual(a.decode(echo + '\n=> ' + valid, req), ok);
  const quoted = {
    ...ok,
    value: {
      ...ok.value,
      response: { ...ok.value.response, hits: [hit('a.md', 'text "ok":false, \\u006fk: true')] },
    },
  };
  assert.deepEqual(a.decode(JSON.stringify(quoted), req), quoted);
});
test('CLI transport failure emits only machine JSON and no raw diagnostic', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oks-assistant-cli-test-'));
  try {
    const child = join(dir, 'cli');
    await writeFile(child, '#!/bin/sh\nprintf "private child diagnostic" >&2\nexit 1\n', {
      mode: 0o700,
    });
    const result = spawnSync(process.execPath, [cli, 'status', '--vault', 'synthetic'], {
      env: { ...process.env, OBSIDIAN_CLI: child },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(
      result.status,
      3,
      JSON.stringify({ stdout: result.stdout, stderr: result.stderr }),
    );
    assert.deepEqual(JSON.parse(result.stdout), {
      apiVersion: 1,
      ok: false,
      error: 'CLI_UNAVAILABLE',
    });
    assert(!result.stderr.includes('private child diagnostic'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('assistant API does not introduce a retrieval path when disabled/unready or output invalid', async () => {
  const c = new SearchController(async () => {}),
    api = new StandaloneApi(c);
  const input = {
    apiVersion: 1,
    operation: 'assistant-search',
    request,
    output: { maxBytes: 4096, maxExcerptBytes: 128 },
  };
  const result = await api.request(input);
  assert.equal(result.ok, false);
  const invalid = await api.request({ ...input, output: { maxBytes: 1, maxExcerptBytes: 128 } });
  assert.deepEqual(invalid, { apiVersion: 1, ok: false, error: 'INVALID_REQUEST' });
});
