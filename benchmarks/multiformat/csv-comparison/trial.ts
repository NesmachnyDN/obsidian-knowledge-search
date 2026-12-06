/** Execute one synthetic cold trial through production cache/search/navigation. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, stat, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { trustedVaultRoot } from '../../../plugin/src/advanced/source';
import { createAttachmentPort } from '../../../plugin/src/standalone/attachment-port';
import { BoundedVaultReader, privateIndexPath } from '../../../plugin/src/standalone/source';
import { GenerationStore } from '../../../plugin/src/standalone/storage';
import { StandaloneEngine } from '../../../plugin/src/standalone/engine';
import { parseMarkdown } from '../../../plugin/src/standalone/markdown';
import { hash, PROTOCOL, type SearchRequest } from '../../../plugin/src/standalone/contracts';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
} from '../../../plugin/src/standalone/hard-search-scope';
import { ComparisonRunner, type Mode, type ProbeRuntime } from './runner';
import { checkLifecycle, checkCancellation } from './lifecycle';

export type CsvCase = {
  source: string;
  status: 'ok' | 'failed' | 'empty';
  rows: string[][];
  judgments: { query: string; row: number; column: number; nativeItemRef: string }[];
};
export type TrialInput = {
  mode: Mode;
  work: string;
  sourceFile: string;
  expectedSha256: string;
  expected: CsvCase;
  absentQueries: string[];
  runtime: ProbeRuntime;
  lifecycle?: boolean;
  negativeQuery?: string;
};
const card = 'card.md';
const excluded = 'excluded/no.csv';
const marker = 'CSV-SCOPE-NEGATIVE-841';
const query = (text: string): SearchRequest => ({
  protocolVersion: PROTOCOL,
  requestId: 'csv-comparison',
  query: text,
  requestedMode: 'lexical',
  matchMode: 'literal',
  limit: 20,
});

function expectedFields(expected: CsvCase) {
  return expected.rows.flatMap((row, r) =>
    row.flatMap((text, c) =>
      text ? [{ text, ref: `row:${r + 1}:col:${c + 1}`, row: r + 1 }] : [],
    ),
  );
}
function inspectExtraction(runner: ComparisonRunner, input: TrialInput): void {
  assert.equal(runner.replies.length, 1);
  const reply = runner.replies[0]!;
  assert.equal(reply.status, input.expected.status);
  if (reply.source) {
    assert.equal(reply.source.sourceId, input.expected.source);
    assert.equal(reply.source.sha256, input.expectedSha256);
  } else assert.equal(reply.error, 'EXTRACTION_FAILED');
  const blocks = reply.source?.blocks ?? [];
  assert.deepEqual(
    blocks.map((b) => ({
      text: b.originalText,
      ref: b.locator.nativeItemRef,
      row: b.locator.row,
    })),
    expectedFields(input.expected),
  );
}
async function inspectSearch(engine: StandaloneEngine, input: TrialInput): Promise<void> {
  assert.equal(engine.status().attachmentCoverage?.csv[input.expected.status], 1);
  for (const judgment of input.expected.judgments) {
    const result = await engine.search(query(judgment.query));
    assert.equal(result.hits.length, 1, judgment.query);
    const hit = result.hits[0]!;
    assert.equal(hit.sourceId, input.expected.source);
    assert.equal(hit.sourceSha256, input.expectedSha256);
    const loc = hit.sourceLocators[0];
    assert.ok(loc && loc.locatorKind === 'native');
    assert.equal(loc.nativeItemRef, judgment.nativeItemRef);
    assert.equal(loc.row, judgment.row);
    assert.equal(hit.attachmentStatus, 'ok');
    await engine.verifyAttachmentHit(hit);
    assert.equal(hit.linkedCards?.length, 1);
    assert.equal(hit.linkedCards?.[0]?.sourceId, card);
    await engine.verifyRelatedCard(hit, hit.linkedCards![0]!);
    const filtered = await engine.search({
      ...query(judgment.query),
      predicates: [{ key: 'project', valueType: 'string', operator: 'eq', value: 'synthetic' }],
    });
    assert.equal(filtered.hits[0]?.sourceId, input.expected.source);
    const rejected = await engine.search({
      ...query(judgment.query),
      predicates: [{ key: 'project', valueType: 'string', operator: 'eq', value: 'wrong' }],
    });
    assert.equal(rejected.hits.length, 0);
  }
  for (const absent of [...input.absentQueries, marker]) {
    assert.equal((await engine.search(query(absent))).hits.length, 0);
  }
  if (input.negativeQuery) {
    const rejected = await engine.search({ ...query(input.negativeQuery), formats: ['csv'] });
    assert.equal(rejected.hits.length, 0);
  }
  assert.equal((await engine.search(query('CSV-MARKDOWN-BASELINE-842'))).hits[0]?.sourceId, card);
}
async function setupTrial(input: TrialInput, base: string) {
  const vault = join(base, 'vault');
  const xdg = join(base, 'xdg');
  const raw = await readFile(input.sourceFile);
  assert.match(input.expected.source, /^(?:[cne][0-9]{2}|table)\.csv$/);
  assert.equal(hash(raw), input.expectedSha256);
  assert.ok(raw.byteLength <= 65536);
  await mkdir(join(vault, 'excluded'), { recursive: true, mode: 0o700 });
  await mkdir(xdg, { mode: 0o700 });
  process.env.XDG_DATA_HOME = xdg;
  await writeFile(join(vault, input.expected.source), raw);
  await writeFile(
    join(vault, card),
    `---\nproject: synthetic\n---\n[[${input.expected.source}]]\nCSV-MARKDOWN-BASELINE-842\n`,
  );
  await writeFile(join(vault, excluded), `Key,Value\nA,${marker}\n`);
  const root = await trustedVaultRoot(vault);
  const scope = captureHardSearchScope({
    version: HARD_SEARCH_SCOPE_VERSION,
    excludedFolders: ['excluded'],
    excludedFiles: [],
  });
  const lifetime = new AbortController();
  const runner = new ComparisonRunner(input.mode, input.runtime);
  const paths = new Set([input.expected.source, card, excluded]);
  const open = async () => {
    const reader = await BoundedVaultReader.openWithScope(
      vault,
      () => [...paths],
      { ...scope, current: () => !lifetime.signal.aborted, retirementSignal: lifetime.signal },
      true,
    );
    const store = await GenerationStore.open(
      privateIndexPath(vault, reader.rootId, 'synthetic'),
      reader.rootId,
    );
    const port = createAttachmentPort(
      root,
      'synthetic',
      { enabled: true, entry: '', interpreter: '' },
      input.runtime.buildIds[input.mode],
      input.runtime.runtimeIds[input.mode],
      runner,
    );
    return new StandaloneEngine(
      reader,
      store,
      { parse: async (path, bytes, id) => parseMarkdown(path, bytes, id), close: async () => {} },
      undefined,
      undefined,
      port,
      (_card, target) => target,
    );
  };
  return { vault, xdg, root, runner, open, lifetime, paths };
}
async function footprint(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) total += await footprint(path);
    else if (entry.isFile()) total += (await stat(path)).size;
    else throw new Error('unexpected derived entry');
  }
  return total;
}
export async function trial(input: TrialInput) {
  const base = await mkdtemp(join(input.work, 'trial-'));
  const previous = process.env.XDG_DATA_HOME;
  let engine: StandaloneEngine | undefined;
  try {
    const { vault, xdg, root, runner, open, lifetime, paths } = await setupTrial(input, base);
    let time = performance.now();
    engine = await open();
    await engine.start();
    await engine.whenIdle();
    inspectExtraction(runner, input);
    await inspectSearch(engine, input);
    assert.equal(runner.calls, 1);
    const coldMs = performance.now() - time;
    const generation = engine.status().generationId;
    await engine.close();
    engine = undefined;
    time = performance.now();
    engine = await open();
    await engine.start();
    await engine.whenIdle();
    await inspectSearch(engine, input);
    assert.equal(runner.calls, 1, 'warm cache/restart');
    assert.equal(engine.status().generationId, generation);
    const warmMs = performance.now() - time;
    const extractorCalls = runner.calls;
    const derivedBytes = await footprint(xdg);
    assert.equal(hash(await readFile(join(vault, input.expected.source))), input.expectedSha256);
    if (input.lifecycle) {
      await checkLifecycle(
        engine,
        vault,
        paths,
        input.expected.source,
        query(input.expected.judgments[0]!.query),
      );
      await checkCancellation(root, input.mode, input.runtime);
    }
    await engine.close();
    engine = undefined;
    lifetime.abort();
    assert.equal(hash(await readFile(input.sourceFile)), input.expectedSha256);
    return {
      status: input.expected.status,
      coldMs,
      warmMs,
      extractorCalls,
      derivedBytes,
      lifecycle: !!input.lifecycle,
      cells: expectedFields(input.expected).length,
      queries: input.expected.judgments.length,
    };
  } finally {
    try {
      await engine?.close();
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      await rm(base, { recursive: true, force: true });
    }
  }
}
if (require.main === module) {
  const input = JSON.parse(process.argv[2]!) as TrialInput;
  trial(input)
    .then((result) => process.stdout.write(JSON.stringify(result) + '\n'))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
