import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
import { WorkerMarkdownParser, type WorkerPort } from '../plugin/src/standalone/worker';
import { syntheticNodeWorkerPort } from './helpers/browser-worker-port';
import {
  BOUNDS,
  PROTOCOL,
  StandaloneError,
  hash,
  makeGeneration,
  type SearchRequest,
  type SearchResponse,
  type Predicate,
} from '../plugin/src/standalone/contracts';
import { parseMarkdown, terms } from '../plugin/src/standalone/markdown';
import { BoundedVaultReader, privateIndexPath } from '../plugin/src/standalone/source';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import { SearchController, uiRequest } from '../plugin/src/search/controller';
import { SourceNavigator, verifySpan } from '../plugin/src/search/navigation';

function newEngine(
  reader: BoundedVaultReader,
  store: GenerationStore,
  yieldJob?: () => Promise<void>,
  now?: () => number,
): StandaloneEngine {
  return new StandaloneEngine(
    reader,
    store,
    new WorkerMarkdownParser(
      join(process.cwd(), '.test-build', 'standalone-worker.js'),
      syntheticNodeWorkerPort,
    ),
    yieldJob,
    now,
  );
}

const FIXTURE = [
  '---',
  'id: "1"',
  'version: 1',
  'enabled: true',
  'missing: null',
  'start: 2026-11-22',
  'tags: ["1", 1, true, null]',
  '---',
  '# Проект 🚀',
  '## Архитектура',
  'REQ-BOR-21: SSD хранит объекты 14 суток.',
  'See [[boreal-cache|Cache]].',
].join('\r\n');
const SECOND = '# Boreal cache\nREQ-BOR-22: HDD archive stores objects.\n';
const search = (query: string, overrides: Partial<SearchRequest> = {}): SearchRequest => ({
  protocolVersion: PROTOCOL,
  requestId: 'synthetic-1',
  query,
  requestedMode: 'lexical',
  limit: 10,
  ...overrides,
});
async function setup(
  source: Record<string, string> = { 'boreal.md': FIXTURE, 'more/note.md': SECOND },
) {
  const root = await mkdtemp(join(tmpdir(), 'oks-04a-synthetic-'));
  const paths = new Set(Object.keys(source));
  for (const [path, content] of Object.entries(source)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const reader = await BoundedVaultReader.open(root, () => [...paths]);
  const store = await GenerationStore.open(
    join(root, '.obsidian/plugins/oks-synthetic-evidence/index'),
    reader.rootId,
  );
  const engine = newEngine(reader, store);
  await engine.start();
  await engine.whenIdle();
  const cleanup = async () => {
    await engine.close();
    await rm(root, { force: true, recursive: true });
  };
  return { root, paths, reader, store, engine, cleanup };
}
function error(code: string) {
  return (e: unknown) => e instanceof StandaloneError && e.code === code;
}
test('canonical extraction preserves raw hash, CRLF byte+codepoint spans, heading hierarchy and literal links', () => {
  const data = Buffer.from(FIXTURE);
  const doc = parseMarkdown('boreal.md', data, hash('root'));
  assert.equal(doc.sha256, hash(data));
  assert.deepEqual(
    doc.properties.map((p) => [p.key, p.valueType]),
    [
      ['id', 'string'],
      ['version', 'number'],
      ['enabled', 'boolean'],
      ['missing', 'null'],
      ['start', 'date'],
      ['tags', 'list'],
    ],
  );
  assert.deepEqual(doc.properties.at(-1)?.value, ['1', 1, true, null]);
  assert.deepEqual(doc.wikiLinks, ['boreal-cache|Cache']);
  const block = doc.blocks.find((b) => b.originalText.startsWith('REQ-'))!;
  assert.deepEqual(block.headings, ['Проект 🚀', 'Архитектура']);
  assert.equal(block.locator.lineStart, 11);
  assert.equal(block.locator.lineEnd, 11);
  assert.equal(
    block.originalText,
    data.subarray(block.locator.byteStart, block.locator.byteEnd).toString(),
  );
  const prefix = data.subarray(0, block.locator.byteStart).toString();
  assert.equal([...prefix].length, block.locator.charStart);
  assert.equal(block.locator.charEnd, block.locator.charStart + [...block.originalText].length);
  assert.equal(doc.blocks[8]?.locator.lineStart, 9);
  assert.notEqual(Buffer.byteLength(prefix), prefix.length);
});
test('typed scalar/list predicates do not coerce, malformed YAML never becomes Properties', async () => {
  const { engine, cleanup } = await setup();
  try {
    const check = async (predicate: Predicate) =>
      (await engine.search(search('REQ-BOR-21', { predicates: [predicate] }))).hits.length;
    assert.equal(await check({ key: 'id', valueType: 'string', value: '1', operator: 'eq' }), 1);
    assert.equal(await check({ key: 'id', valueType: 'number', value: 1, operator: 'eq' }), 0);
    assert.equal(await check({ key: 'version', valueType: 'number', value: 1, operator: 'eq' }), 1);
    assert.equal(
      await check({ key: 'version', valueType: 'string', value: '1', operator: 'eq' }),
      0,
    );
    assert.equal(
      await check({ key: 'enabled', valueType: 'boolean', value: true, operator: 'eq' }),
      1,
    );
    assert.equal(
      await check({ key: 'missing', valueType: 'null', value: null, operator: 'eq' }),
      1,
    );
    assert.equal(
      await check({ key: 'missing', valueType: 'string', value: 'null', operator: 'eq' }),
      0,
    );
    assert.equal(
      await check({ key: 'start', valueType: 'date', value: '2026-11-22', operator: 'eq' }),
      1,
    );
    assert.equal(
      await check({ key: 'tags', valueType: 'list', value: 1, operator: 'contains' }),
      1,
    );
    assert.equal(
      await check({ key: 'tags', valueType: 'list', value: '1', operator: 'contains' }),
      1,
    );
    assert.equal(
      await check({ key: 'tags', valueType: 'list', value: false, operator: 'contains' }),
      0,
    );
    assert.equal(
      await check({ key: 'tags', valueType: 'list', value: [1, '1', true, null], operator: 'eq' }),
      0,
    );
    await assert.rejects(
      engine.search(
        search('SSD', {
          predicates: [
            {
              key: 'enabled',
              valueType: 'boolean',
              value: 'true' as unknown as boolean,
              operator: 'eq',
            },
          ],
        }),
      ),
      error('INVALID_REQUEST'),
    );
  } finally {
    await cleanup();
  }
  const invalid = parseMarkdown(
    'bad.md',
    Buffer.from('---\na: 1\na: "1"\n---\n# still retained'),
    hash('root'),
  );
  assert.equal(invalid.extractionStatus, 'partial');
  assert.deepEqual(invalid.properties, []);
});
test('lexical exact identifiers, Unicode RU/EN, scope, deterministic tie, filters BEFORE Top-K and original EvidenceHit', async () => {
  const { engine, cleanup } = await setup();
  try {
    const one = await engine.search(search('REQ-BOR-21'));
    assert.equal(one.status, 'ok');
    assert.equal(one.hits[0]?.originalExcerpt, 'REQ-BOR-21: SSD хранит объекты 14 суток.');
    assert.equal(one.hits[0]?.sourceLocators[0]?.lineStart, 11);
    assert.equal(one.hits[0]?.retrievalMode, 'lexical');
    assert.match(one.hits[0]?.indexGenerationId ?? '', /^[a-f0-9]{64}$/);
    assert.equal(one.hits[0]?.sourceSha256, hash(FIXTURE));
    assert.deepEqual(await engine.search(search('REQ-BOR-21')), one);
    assert.equal((await engine.search(search('объекты'))).hits.length, 1);
    assert.equal((await engine.search(search('HDD', { scope: ['boreal.md'] }))).hits.length, 0);
    assert.equal((await engine.search(search('HDD', { scope: ['more/note.md'] }))).hits.length, 1);
    assert.equal(
      (
        await engine.search(
          search('SSD', {
            limit: 1,
            predicates: [{ key: 'id', valueType: 'string', value: '1', operator: 'eq' }],
          }),
        )
      ).hits[0]?.sourceId,
      'boreal.md',
    );
    assert.equal(
      (await engine.search(search('SSD', { requestedMode: 'hybrid' }))).error,
      'CAPABILITY_UNAVAILABLE',
    );
    assert.equal((await engine.search(search('SSD', { requestedMode: 'dense' }))).hits.length, 0);
    assert.deepEqual(terms('REQ-BOR-21 POST /v2/items'), [
      'req-bor-21',
      'req',
      'bor',
      '21',
      'post',
      'v2/items',
      'v2',
      'items',
    ]);
    const dense = Array.from({ length: 4114 }, (_, i) => `term${i}`).join(' ');
    assert.equal(terms(dense).length, 4114, 'measured P1.5 TXT lexical density remains admitted');
    const over = Array.from({ length: 8193 }, (_, i) => `overflow${i}`).join(' ');
    assert.throws(
      () => terms(over),
      /INDEX_LIMIT/,
      'lexical density remains independently bounded',
    );
  } finally {
    await cleanup();
  }
});
test('05E-A1: literal occurrences and ordered phrases preserve original Unicode evidence without token-only false positives', async () => {
  const { root, engine, cleanup } = await setup();
  try {
    assert.equal((await engine.search(search('ранит'))).hits.length, 0);
    const substring = await engine.search(search('ранит', { matchMode: 'literal' }));
    assert.equal(substring.status, 'ok');
    assert.equal(substring.hits.length, 1);
    assert.equal(substring.hits[0]?.sourceId, 'boreal.md');
    assert.equal(substring.hits[0]?.sourceSha256, hash(FIXTURE));
    assert.equal(substring.hits[0]?.sourceLocators[0]?.lineStart, 11);
    assert.equal(substring.hits[0]?.originalExcerpt, 'REQ-BOR-21: SSD хранит объекты 14 суток.');
    assert.equal(
      (await engine.search(search('ssd ХРАНИТ', { matchMode: 'literal' }))).hits.length,
      1,
    );
    assert.equal(
      (await engine.search(search('хранит SSD', { matchMode: 'literal' }))).hits.length,
      0,
    );
    assert.equal((await engine.search(search('хранит SSD'))).hits.length, 1);
    assert.equal(
      (await engine.search(search('[[boreal-cache|', { matchMode: 'literal' }))).hits.length,
      1,
    );
    assert.equal(
      (await engine.search(search('ags: [', { matchMode: 'literal' }))).hits.length,
      0,
      'frontmatter must not leak into body substring search',
    );
    assert.equal(
      (await engine.search(search('Проект 🚀', { matchMode: 'literal' }))).hits[0]
        ?.sourceLocators[0]?.lineStart,
      9,
    );
    assert.equal(
      (
        await engine.search(
          search('ранит', {
            matchMode: 'literal',
            predicates: [{ key: 'enabled', valueType: 'boolean', value: false, operator: 'eq' }],
          }),
        )
      ).hits.length,
      0,
    );
    await assert.rejects(
      engine.search(
        search('SSD', {
          matchMode: 'regex' as unknown as SearchRequest['matchMode'],
        }),
      ),
      error('INVALID_REQUEST'),
    );
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('хранит', 'удалено'));
    assert.equal(
      (await engine.search(search('ранит', { matchMode: 'literal' }))).hits.length,
      0,
      'stale evidence must be revoked even if file events were missed',
    );
  } finally {
    await cleanup();
  }
});

test('B9: mixed-case and Unicode source order remains stable without false reconciliation', async () => {
  const { root, reader, store, engine, cleanup } = await setup({
    'Z.md': 'REQ-MIX-UPPER: original upper-case file\n',
    'a.md': 'REQ-MIX-LOWER: original lower-case file\n',
    'Ёж.md': 'REQ-MIX-RU: исходный документ\n',
    'écho.md': 'REQ-MIX-UNICODE: accented name\n',
  });
  const realRead = reader.read.bind(reader);
  let readCount = 0;
  let restarted: StandaloneEngine | null = null;
  try {
    const generation = engine.status().generationId;
    assert.equal(engine.status().status, 'ready');
    reader.read = async (path) => {
      readCount++;
      return realRead(path);
    };
    for (let i = 0; i < 3; i++) {
      const negative = await engine.search(search('REQ-MIX-NOT-FOUND'));
      assert.equal(negative.status, 'ok');
      assert.equal(negative.error, null);
      assert.deepEqual(negative.hits, []);
      assert.equal(negative.indexGenerationId, generation);
      assert.equal(engine.status().busy, false);
    }
    assert.equal(readCount, 0, 'stable negative queries must not trigger a full source audit');
    for (const [term, path] of [
      ['REQ-MIX-UPPER', 'Z.md'],
      ['REQ-MIX-LOWER', 'a.md'],
      ['REQ-MIX-RU', 'Ёж.md'],
      ['REQ-MIX-UNICODE', 'écho.md'],
    ] as const) {
      const result = await engine.search(search(term, { scope: [path] }));
      assert.equal(result.status, 'ok');
      assert.equal(result.hits.length, 1);
      assert.equal(result.hits[0]?.sourceId, path);
      assert.equal(result.indexGenerationId, generation);
    }
    await writeFile(join(root, 'Z.md'), 'REQ-MIX-CHANGED: missed modify event\n');
    const missed = await engine.search(search('REQ-MIX-CHANGED'));
    assert.equal(missed.status, 'degraded');
    assert.equal(missed.error, 'RECONCILING');
    assert.equal(missed.hits.length, 0);
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    const repaired = await engine.search(search('REQ-MIX-CHANGED'));
    assert.equal(repaired.status, 'ok');
    assert.equal(repaired.hits.length, 1);
    assert.equal((await engine.search(search('REQ-MIX-UPPER'))).hits.length, 0);
    await engine.close();
    restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    await restarted.whenIdle();
    assert.equal(restarted.status().status, 'ready');
    const recovered = await restarted.search(search('REQ-MIX-CHANGED'));
    assert.equal(recovered.status, 'ok');
    assert.equal(recovered.hits.length, 1);
    assert.equal(recovered.indexGenerationId, repaired.indexGenerationId);
  } finally {
    reader.read = realRead;
    await restarted?.close();
    await cleanup();
  }
});

test(
  'P1.5 operational envelope persists 3,588 scoped sources and incrementally reconciles one change',
  { timeout: 60000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'oks-p15-envelope-'));
    const paths: string[] = [];
    let engine: StandaloneEngine | undefined, restarted: StandaloneEngine | undefined;
    let parses = 0;
    const parser = {
      parse: async (path: string, bytes: Uint8Array, rootId: string) => {
        parses++;
        return parseMarkdown(path, bytes, rootId);
      },
      close: async () => {},
    };
    try {
      assert.equal(BOUNDS.sources, 512, 'AI/graph source guard remains separate');
      assert.equal(BOUNDS.blocks, 32768, 'dense evidence limit remains separate');
      assert.equal(BOUNDS.markdownBlocks, 262144);
      const wideLine = Array.from({ length: 300 }, (_, j) => `term${j}`).join(' ');
      assert.equal(BOUNDS.practicalSources, 8192);
      assert.equal(BOUNDS.practicalBlocksPerSource, 65536);
      assert.equal(BOUNDS.practicalBlocks, 4194304);
      assert.equal(BOUNDS.generationBytes, 256 * 1024 * 1024);
      assert.equal(BOUNDS.practicalGenerationBytes, 2 * 1024 * 1024 * 1024);
      for (let i = 0; i < 3588; i++) {
        const path = `corpus/${String(i).padStart(4, '0')}.md`;
        paths.push(path);
        if (i === 0) await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(
          join(root, path),
          `# Synthetic ${i}\nP15-TOKEN-${i}\n${'body line\n'.repeat(10)}${i === 0 ? wideLine + '\n' : ''}`,
        );
      }
      const reader = await BoundedVaultReader.open(root, () => paths);
      const store = await GenerationStore.open(join(root, '.derived-index'), reader.rootId);
      engine = new StandaloneEngine(reader, store, parser);
      await engine.start();
      await engine.whenIdle();
      const first = engine.status().generationId;
      assert.equal(engine.status().sources, 3588);
      assert.ok(engine.status().records > 32768);
      assert.equal((await engine.search(search('term299'))).hits[0]?.sourceId, paths[0]);
      assert.equal(parses, 3588);
      for (let i = 0; i < 3; i++) {
        const result: SearchResponse = await engine.search(search('P15-ABSENT'));
        assert.equal(result.status, 'ok');
        assert.equal(result.indexGenerationId, first);
      }
      assert.equal(parses, 3588, 'ordinary queries must not rebuild the generation');
      await engine.close();
      engine = undefined;
      restarted = new StandaloneEngine(
        reader,
        await GenerationStore.open(store.dir, reader.rootId),
        parser,
      );
      await restarted.start();
      await restarted.whenIdle();
      assert.equal(restarted.status().generationId, first);
      assert.equal(parses, 3588, 'compatible persisted source records must be reused');
      const changed = paths[1700]!;
      await writeFile(join(root, changed), '# Changed\nP15-UPDATED\n');
      restarted.changed(changed);
      await restarted.whenIdle();
      assert.equal(parses, 3589, 'one changed source must be the only reparsed source');
      assert.equal((await restarted.search(search('P15-UPDATED'))).hits[0]?.sourceId, changed);
    } finally {
      await engine?.close();
      await restarted?.close();
      await rm(root, { force: true, recursive: true });
    }
  },
);

test('invalid protocol, query, scope, type, version, unsupported source', async () => {
  const { engine, reader, cleanup } = await setup();
  try {
    for (const query of ['', ' ', 'x'.repeat(BOUNDS.queryBytes + 1)]) {
      await assert.rejects(engine.search(search(query)), error('INVALID_REQUEST'));
    }
    await assert.rejects(
      engine.search(search('x', { protocolVersion: 9 as 2 })),
      error('INVALID_REQUEST'),
    );
    await assert.rejects(
      engine.search(search('x', { scope: ['../outside.md'] })),
      error('INVALID_REQUEST'),
    );
    await assert.rejects(reader.read('not.md/../outside.md'), error('SOURCE_REJECTED'));
    await assert.rejects(reader.read('some.pdf'), error('SOURCE_REJECTED'));
    assert.throws(
      () => parseMarkdown('x.md', Buffer.from([0xff]), reader.rootId),
      error('INVALID_UTF8'),
    );
    assert.throws(
      () => parseMarkdown('x.md', Buffer.alloc(BOUNDS.fileBytes + 1), reader.rootId),
      error('SOURCE_LIMIT'),
    );
  } finally {
    await cleanup();
  }
});
test('lifecycle: restart, create, modify, rename, delete and stale suppression without any events', async () => {
  const { engine, root, paths, reader, store, cleanup } = await setup();
  try {
    const original = await engine.search(search('SSD'));
    const oldId = original.indexGenerationId;
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD хранит', 'HDD хранит'));
    const stale = await engine.search(search('SSD'));
    assert.equal(stale.hits.length, 0);
    assert.equal(stale.staleSourceCount, 1);
    assert.equal(stale.status, 'degraded');
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal((await engine.search(search('HDD'))).hits.length >= 1, true);
    assert.notEqual(engine.status().generationId, oldId);
    const reloaded = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await reloaded.start();
    await reloaded.whenIdle();
    assert.equal((await reloaded.search(search('HDD'))).hits.length >= 1, true);
    await reloaded.close();
    await mkdir(join(root, 'new'), { recursive: true });
    await writeFile(join(root, 'new/new.md'), '# New\nREQ-NEW-1: fresh note.');
    paths.add('new/new.md');
    engine.changed('new/new.md');
    await engine.whenIdle();
    assert.equal((await engine.search(search('REQ-NEW-1'))).hits.length, 1);
    await rename(join(root, 'new/new.md'), join(root, 'new/moved.md'));
    paths.delete('new/new.md');
    paths.add('new/moved.md');
    assert.equal((await engine.search(search('REQ-NEW-1'))).hits.length, 0);
    engine.changed('new/new.md');
    engine.changed('new/moved.md');
    await engine.whenIdle();
    assert.equal((await engine.search(search('REQ-NEW-1'))).hits[0]?.sourceId, 'new/moved.md');
    await rm(join(root, 'new/moved.md'));
    paths.delete('new/moved.md');
    engine.changed('new/moved.md');
    await engine.whenIdle();
    assert.equal((await engine.search(search('REQ-NEW-1'))).hits.length, 0);
  } finally {
    await cleanup();
  }
});
test('cancellation prevents publication; failed commit keeps committed generation and degrades', async () => {
  const { root, reader, store, cleanup } = await setup();
  const initial = (await store.load()).generation!;
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const enteredGate = new Promise<void>((r) => {
    entered = r;
  });
  let block = true;
  const pause = new Promise<void>((r) => {
    release = r;
  });
  const engine = newEngine(reader, store, async () => {
    if (block) {
      entered();
      await pause;
    }
  });
  try {
    await engine.start();
    await enteredGate;
    engine.cancel();
    block = false;
    release();
    await engine.whenIdle();
    assert.equal(engine.status().generationId, initial.generationId);
    assert.equal(engine.status().error, 'CANCELLED');
    const real = store.commit.bind(store);
    store.commit = async () => {
      throw new StandaloneError('INDEX_IO_ERROR');
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().generationId, initial.generationId);
    assert.equal(engine.status().status, 'degraded');
    assert.equal((await engine.search(search('SSD'))).hits.length, 0);
    store.commit = real;
    engine.rebuild();
    await engine.whenIdle();
    assert.equal((await engine.search(search('GPU'))).hits.length, 1);
  } finally {
    await engine.close();
    await cleanup();
  }
});
test('05D B2 regression: canceled first CURRENT publish removes authenticated orphan before plugin reload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oks05d-standalone-first-cancel-'));
  try {
    await writeFile(join(root, 'fixture.md'), '# Synthetic\\nREQ-LIFE-1\\n');
    const reader = await BoundedVaultReader.open(root, () => ['fixture.md']);
    const dir = join(root, 'derived');
    const store = await GenerationStore.open(dir, reader.rootId);
    const initial = makeGeneration(reader.rootId, []);
    await assert.rejects(
      store.commit(initial, () => {
        throw new StandaloneError('CANCELLED');
      }),
      error('CANCELLED'),
    );
    const names = await fsPromises.readdir(dir);
    assert.equal(names.includes('CURRENT'), false);
    assert.equal(
      names.some((name) => name.startsWith('gen-')),
      false,
      'never leave first unpublished generation to poison a reloaded Standalone',
    );
    const reopened = await GenerationStore.open(dir, reader.rootId);
    const empty = await reopened.load();
    assert.equal(empty.generation, null);
    assert.equal(empty.error, null);
    await reopened.commit(initial);
    assert.equal(
      (await (await GenerationStore.open(dir, reader.rootId)).load()).generation?.generationId,
      initial.generationId,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('B1: cancel inside a pending store commit vetoes CURRENT and survives restart', async () => {
  const { root, reader, store, cleanup } = await setup();
  const original = (await store.load()).generation!;
  const commit = store.commit.bind(store);
  let entered: () => void = () => {};
  let release: () => void = () => {};
  const enteredCommit = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const commitGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  store.commit = async (next, beginPublication, onPublished) => {
    entered();
    await commitGate; // Delayed asynchronous commit: not the earlier parser/yield gate.
    return commit(next, beginPublication, onPublished);
  };
  const engine = newEngine(reader, store);
  try {
    await engine.start();
    await engine.whenIdle();
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await enteredCommit;
    assert.equal(engine.cancel(), true);
    release();
    await engine.whenIdle();
    assert.equal(engine.status().error, 'CANCELLED');
    assert.equal(engine.status().generationId, original.generationId);
    const disk = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(disk.generation?.generationId, original.generationId);
    const restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    try {
      await restarted.start();
      assert.equal((await restarted.search(search('SSD'))).hits.length, 0); // Stale SHA suppressed.
      await restarted.whenIdle();
      assert.equal((await restarted.search(search('GPU'))).hits.length, 1);
    } finally {
      await restarted.close();
    }
  } finally {
    release();
    await engine.close();
    await cleanup();
  }
});

test('B1: unload during delayed commit vetoes CURRENT before publication', async () => {
  const { root, reader, store, cleanup } = await setup();
  const original = (await store.load()).generation!;
  const commit = store.commit.bind(store);
  let entered: () => void = () => {};
  let release: () => void = () => {};
  const enteredCommit = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const commitGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  store.commit = async (next, beginPublication, onPublished) => {
    entered();
    await commitGate;
    return commit(next, beginPublication, onPublished);
  };
  const engine = newEngine(reader, store);
  try {
    await engine.start();
    await engine.whenIdle();
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await enteredCommit;
    const unloading = engine.close();
    release();
    await unloading;
    const persisted = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(persisted.generation?.generationId, original.generationId);
  } finally {
    release();
    await engine.close();
    await cleanup();
  }
});

test('B1: cancel at CURRENT rename boundary is deferred, not falsely acknowledged', async () => {
  const { root, reader, store, cleanup } = await setup();
  const commit = store.commit.bind(store);
  let engine: StandaloneEngine;
  let observedBoundary = false;
  store.commit = async (next, beginPublication, onPublished) =>
    commit(
      next,
      () => {
        beginPublication?.(); // The actual store invokes this immediately before rename.
        observedBoundary = true;
        assert.equal(engine.cancel(), false);
        assert.equal(engine.status().error, 'CANCEL_DEFERRED');
      },
      onPublished,
    );
  engine = newEngine(reader, store);
  try {
    await engine.start();
    await engine.whenIdle();
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(observedBoundary, true);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'CANCEL_DEFERRED');
    const durable = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(engine.status().generationId, durable.generation?.generationId);
    assert.equal((await engine.search(search('GPU'))).hits.length, 1);
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
  } finally {
    await engine.close();
    await cleanup();
  }
});

// These cases fault-inject real Node filesystem operations, not GenerationStore.commit.
// The on-disk CURRENT, PREVIOUS and generation files are independently reopened.
test('B3: post-publish GC EACCES with deferred cancel preserves CURRENT and memory, then cleans orphans', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realUnlink = fsPromises.unlink;
  let releaseGc: () => void = () => {};
  let gcEntered: () => void = () => {};
  const gcGate = new Promise<void>((resolve) => {
    releaseGc = resolve;
  });
  const enteredGc = new Promise<void>((resolve) => {
    gcEntered = resolve;
  });
  let restart: StandaloneEngine | null = null;
  let injected = false;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    assert.notEqual(a, b);

    (fsPromises as { unlink: typeof realUnlink }).unlink = async (path) => {
      if (String(path) === join(store.dir, 'gen-' + a + '.json')) {
        injected = true;
        gcEntered();
        await gcGate;
        throw Object.assign(new Error('synthetic GC EACCES'), { code: 'EACCES' });
      }
      return realUnlink(path);
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'NPU'));
    engine.changed('boreal.md');
    await enteredGc;
    // The durable and observable generation already switched BEFORE awaited GC.
    const c = JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId as string;
    assert.notEqual(c, b);
    assert.equal(engine.status().generationId, c);
    assert.equal(engine.status().error, 'COMMIT_FINALIZING');
    const duringGc = await engine.search(search('NPU'));
    assert.equal(duringGc.status, 'degraded');
    assert.equal(duringGc.indexGenerationId, c);
    assert.ok(duringGc.hits.length > 0);
    assert.ok(duringGc.hits.every((hit) => hit.indexGenerationId === c));
    assert.equal(engine.cancel(), false);
    assert.equal(engine.status().error, 'CANCEL_DEFERRED');
    releaseGc();
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(engine.status().generationId, c);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_GC_FAILED');
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'CANCEL_DEFERRED');
    const durable = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(durable.generation?.generationId, c);
    assert.equal((await engine.search(search('NPU'))).hits.length, 1);
    assert.equal((await readFile(join(root, 'boreal.md'), 'utf8')).includes('NPU'), true);

    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().generationId, c);
    assert.equal((await restart.search(search('NPU'))).hits.length, 1);
    await restart.close();
    restart = null;

    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'TPU'));
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal((await engine.search(search('TPU'))).hits.length, 1);
    const gens = (await fsPromises.readdir(store.dir)).filter((f) =>
      /^gen-[0-9a-f]{64}\.json$/.test(f),
    );
    assert.equal(gens.length, 2); // CURRENT plus valid PREVIOUS, no orphan leak.
    const clean = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(clean.generation?.generationId, engine.status().generationId);
  } finally {
    releaseGc();
    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    await restart?.close();
    await cleanup();
  }
});

test('B3: unload during post-publication GC keeps durable CURRENT and permits a clean reload', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realUnlink = fsPromises.unlink;
  let releaseGc: () => void = () => {};
  let entered: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGc = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let restart: StandaloneEngine | null = null;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    (fsPromises as { unlink: typeof realUnlink }).unlink = async (path) => {
      if (String(path) === join(store.dir, 'gen-' + a + '.json')) {
        entered();
        await gate;
      }
      return realUnlink(path);
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'NPU'));
    engine.changed('boreal.md');
    await started;
    const c = JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId as string;
    assert.equal(engine.status().generationId, c);
    const closing = engine.close();
    releaseGc();
    await closing;
    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    const disk = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(disk.generation?.generationId, c);
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().generationId, c);
    assert.equal((await restart.search(search('NPU'))).hits.length, 1);
    assert.equal((await readFile(join(root, 'boreal.md'), 'utf8')).includes('NPU'), true);
  } finally {
    releaseGc();
    (fsPromises as { unlink: typeof realUnlink }).unlink = realUnlink;
    await restart?.close();
    await cleanup();
  }
});

test('B3: CURRENT rename success with directory fsync failure reports uncertainty and keeps same generation', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realRename = fsPromises.rename;
  const realOpen = fsPromises.open;
  let renamedCurrent = false,
    injected = false;
  let restart: StandaloneEngine | null = null;
  try {
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    const current = join(store.dir, 'CURRENT');
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      await realRename(src, dst);
      if (String(dst) === current) renamedCurrent = true;
    };
    (fsPromises as { open: typeof realOpen }).open = async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (renamedCurrent && String(path) === store.dir && !injected) {
        injected = true;
        return new Proxy(handle, {
          get(target, prop) {
            if (prop === 'sync')
              return async () => {
                throw Object.assign(new Error('synthetic directory fsync EIO'), { code: 'EIO' });
              };
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      return handle;
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'NPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(injected, true);
    const c = JSON.parse(await readFile(current, 'utf8')).generationId as string;
    assert.notEqual(c, b);
    assert.equal(engine.status().generationId, c);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal((await engine.search(search('NPU'))).hits.length, 1);

    (fsPromises as { open: typeof realOpen }).open = realOpen;
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().generationId, c);
    assert.equal((await restart.search(search('NPU'))).hits.length, 1);
    const previous = JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8'));
    assert.equal(previous.generationId, b);
    await restart.close();
    restart = null;

    // Reconciliation can clear the uncertainty after a new durable publication.
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'TPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('TPU'))).hits.length, 1);
  } finally {
    (fsPromises as { open: typeof realOpen }).open = realOpen;
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await restart?.close();
    await cleanup();
  }
});

test('B3: CURRENT rename rejection before publication preserves prior generation and recovers on retry', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const realRename = fsPromises.rename;
  const before = engine.status().generationId!;
  let injected = false;
  try {
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        throw Object.assign(new Error('synthetic rename EACCES'), { code: 'EACCES' });
      }
      return realRename(src, dst);
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(engine.status().generationId, before);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'IO_FAILURE');
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal(
      (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
        ?.generationId,
      before,
    );
    assert.equal((await engine.search(search('SSD'))).hits.length, 0); // Source freshness suppresses stale bytes.

    (fsPromises as { rename: typeof realRename }).rename = realRename;
    engine.rebuild();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('GPU'))).hits.length, 1);
    assert.equal(
      (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
        ?.generationId,
      engine.status().generationId,
    );
  } finally {
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await cleanup();
  }
});

test('corrupt CURRENT falls back to previous full generation and suppresses superseded hits', async () => {
  const { root, engine, reader, store, cleanup } = await setup();
  try {
    const old = engine.status().generationId;
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    const newer = engine.status().generationId;
    assert.notEqual(old, newer);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt');
    const recovered = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, old);
    const oldEngine = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await oldEngine.start();
    // Current authoritative source no longer matches the old recovered snapshot.
    assert.equal((await oldEngine.search(search('SSD'))).hits.length, 0);
    await oldEngine.whenIdle();
    await oldEngine.close();
  } finally {
    await cleanup();
  }
});
test('B2: two consecutive corrupt CURRENT events preserve the recovered PREVIOUS generation', async () => {
  const { reader, store, cleanup } = await setup();
  try {
    const a = (await store.load()).generation!;
    const b = makeGeneration(reader.rootId, [
      parseMarkdown('b.md', Buffer.from('# B\nREQ-B-2'), reader.rootId),
    ]);
    const c = makeGeneration(reader.rootId, [
      parseMarkdown('c.md', Buffer.from('# C\nREQ-C-3'), reader.rootId),
    ]);
    await store.commit(b);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt-1');
    const afterFirstCrash = await GenerationStore.open(store.dir, reader.rootId);
    const recovered = await afterFirstCrash.load();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, a.generationId);
    await afterFirstCrash.commit(c);
    const savedPrevious = JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8'));
    assert.equal(savedPrevious.generationId, a.generationId);
    assert.equal(
      (await readFile(join(store.dir, 'gen-' + a.generationId + '.json'))).length > 0,
      true,
    );
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt-2');
    const afterSecondCrash = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(afterSecondCrash.recovered, true);
    assert.equal(afterSecondCrash.generation?.generationId, a.generationId);
    assert.equal(afterSecondCrash.error, 'INDEX_CORRUPT');
  } finally {
    await cleanup();
  }
});

test('B2: startup reconciliation repairs corrupt CURRENT even with unchanged source versions', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  let restart: StandaloneEngine | undefined;
  try {
    const original = (await store.load()).generation!;
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    await writeFile(join(root, 'boreal.md'), FIXTURE);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt');
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    await restart.whenIdle();
    assert.equal(restart.status().status, 'ready');
    assert.equal(restart.status().generationId, original.generationId);
    const verified = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(verified.recovered, false);
    assert.equal(verified.error, null);
    assert.equal(verified.generation?.generationId, original.generationId);
    assert.equal((await restart.search(search('SSD'))).hits.length, 1);
  } finally {
    await restart?.close();
    await cleanup();
  }
});

test('symlink source and foreign copied Vault cache fail closed; empty/emoji-only Markdown do not invent evidence', async () => {
  const { root, reader, store, engine, cleanup } = await setup();
  const external = join(root, 'outside.txt');
  try {
    await writeFile(external, 'not a vault note');
    await symlink(external, join(root, 'link.md'));
    await assert.rejects(reader.read('link.md'));
    assert.equal(
      parseMarkdown('empty.md', Buffer.alloc(0), reader.rootId).extractionStatus,
      'empty',
    );
    assert.equal(
      parseMarkdown('emoji.md', Buffer.from('😀 🚀'), reader.rootId).blocks[0]?.terms.length,
      0,
    );
    const alien = await mkdtemp(join(tmpdir(), 'oks-04a-foreign-'));
    try {
      const other = await BoundedVaultReader.open(alien, () => []);
      const wrong = await GenerationStore.open(store.dir, other.rootId);
      await assert.rejects(wrong.load(), error('VAULT_IDENTITY_CHANGED'));
    } finally {
      await rm(alien, { recursive: true, force: true });
    }
  } finally {
    await cleanup();
  }
});

test('language-neutral source fixture parity: Python reference vs native schema semantics', async () => {
  const fixtures: {
    version: string;
    cases: {
      path: string;
      text: string;
      sha256: string;
      referenceParserStatus: string;
      nativeExtractionStatus: string;
      invalidTypedProperties: boolean;
      blocks: {
        kind: string;
        text: string;
        lineStart: number;
        byteStart: number;
        byteEnd: number;
        charStart: number;
        charEnd: number;
        headings: string[];
        wikiLinks: string[];
      }[];
    }[];
  } = JSON.parse(await readFile('contracts/fixtures/standalone-v2.json', 'utf8'));
  assert.equal(fixtures.version, 'oks-04a-lexical-contract-v1');
  for (const fixture of fixtures.cases) {
    const bytes = Buffer.from(fixture.text, 'utf8');
    assert.equal(hash(bytes), fixture.sha256);
    const actual = parseMarkdown(fixture.path, bytes, hash('synthetic-root'));
    assert.equal(actual.extractionStatus, fixture.nativeExtractionStatus, fixture.path);
    assert.equal(actual.sha256, fixture.sha256);
    assert.equal(actual.blocks.length, fixture.blocks.length, fixture.path);
    for (let i = 0; i < fixture.blocks.length; i++) {
      const block = actual.blocks[i]!,
        expected = fixture.blocks[i]!;
      assert.equal(block.originalText, expected.text);
      assert.equal(block.kind, expected.kind);
      assert.equal(block.locator.lineStart, expected.lineStart);
      assert.equal(block.locator.byteStart, expected.byteStart);
      assert.equal(block.locator.byteEnd, expected.byteEnd);
      assert.equal(block.locator.charStart, expected.charStart);
      assert.equal(block.locator.charEnd, expected.charEnd);
      assert.deepEqual(block.headings, expected.headings);
      assert.deepEqual(block.wikiLinks, expected.wikiLinks);
      assert.equal(bytes.subarray(expected.byteStart, expected.byteEnd).toString(), expected.text);
    }
    if (fixture.invalidTypedProperties) assert.equal(actual.properties.length, 0);
  }
});

test('unknown index schema fails closed until explicitly rebuilt; source remains untouched', async () => {
  const { root, reader, store, cleanup } = await setup();
  const sourceBefore = await readFile(join(root, 'boreal.md'));
  try {
    const pointer = JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8'));
    pointer.schemaVersion = 'oks-other-version';
    await writeFile(join(store.dir, 'CURRENT'), JSON.stringify(pointer));
    const nextStore = await GenerationStore.open(store.dir, reader.rootId);
    const engine = newEngine(reader, nextStore);
    try {
      await engine.start();
      await engine.whenIdle();
      assert.equal(engine.status().status, 'failed');
      assert.equal(engine.status().error, 'INDEX_INCOMPATIBLE');
      assert.equal((await engine.search(search('SSD'))).hits.length, 0);
      assert.equal(
        (await readFile(join(store.dir, 'CURRENT'), 'utf8')).includes('oks-other-version'),
        true,
      );
      engine.rebuild();
      await engine.whenIdle();
      assert.equal(engine.status().status, 'ready');
      assert.equal((await engine.search(search('SSD'))).hits.length, 1);
      assert.deepEqual(await readFile(join(root, 'boreal.md')), sourceBefore);
    } finally {
      await engine.close();
    }
  } finally {
    await cleanup();
  }
});
test('crash orphan stage is reclaimed only after grace; foreign cache files never touched', async () => {
  const { store, reader, cleanup } = await setup();
  try {
    const old = join(store.dir, '.stage-12345678-1234-4123-8123-123456789abc');
    const unknown = join(store.dir, 'user-owned.data');
    await writeFile(old, 'synthetic interrupted publish');
    await writeFile(unknown, 'DO_NOT_DELETE');
    const time = new Date(Date.now() - 180000);
    await utimes(old, time, time);
    const reopened = await GenerationStore.open(store.dir, reader.rootId);
    assert.equal((await reopened.load()).generation !== null, true);
    await assert.rejects(stat(old), { code: 'ENOENT' });
    assert.equal(await readFile(unknown, 'utf8'), 'DO_NOT_DELETE');
  } finally {
    await cleanup();
  }
});
test('source mutated while snapshot build is in flight cannot be published', async () => {
  const { root, reader, store, cleanup } = await setup();
  let mutated = false;
  const concurrent = newEngine(reader, store, async () => {
    if (!mutated) {
      mutated = true;
      await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    }
  });
  try {
    const previous = (await store.load()).generation!;
    await concurrent.start();
    await concurrent.whenIdle();
    assert.equal(mutated, true);
    assert.equal(concurrent.status().generationId, previous.generationId);
    assert.equal(concurrent.status().status, 'degraded');
    assert.equal((await concurrent.search(search('SSD'))).hits.length, 0);
    concurrent.rebuild();
    await concurrent.whenIdle();
    assert.equal(concurrent.status().status, 'ready');
    assert.equal((await concurrent.search(search('GPU'))).hits.length, 1);
  } finally {
    await concurrent.close();
    await cleanup();
  }
});
test('unload during active indexing aborts unpublished generation', async () => {
  const { root, reader, store, cleanup } = await setup();
  let entered: () => void = () => {};
  let release: () => void = () => {};
  const enteredGate = new Promise<void>((resolve) => (entered = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  const previous = (await store.load()).generation!.generationId;
  const run = newEngine(reader, store, async () => {
    entered();
    await gate;
  });
  try {
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    await run.start();
    await enteredGate;
    const close = run.close();
    release();
    await close;
    assert.equal(
      (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
        ?.generationId,
      previous,
    );
  } finally {
    release();
    await cleanup();
  }
});
test('scoped directory symlink cannot escape source root; corrupt derived directory symlink rejected', async () => {
  const { root, reader, cleanup } = await setup();
  const outside = await mkdtemp(join(tmpdir(), 'oks-04a-foreign-'));
  try {
    await writeFile(join(outside, 'secret.md'), 'synthetic inaccessible note');
    await symlink(outside, join(root, 'outside-dir'));
    await assert.rejects(reader.read('outside-dir/secret.md'), error('SOURCE_REJECTED'));
    await symlink(outside, join(root, 'fake-cache'));
    await assert.rejects(
      GenerationStore.open(join(root, 'fake-cache/index'), reader.rootId),
      error('CACHE_PATH_REJECTED'),
    );
  } finally {
    await rm(outside, { recursive: true, force: true });
    await cleanup();
  }
});
test('size limit, invalid prefix and empty markdown are deterministic fail-closed', async () => {
  const { root, paths, engine, reader, cleanup } = await setup();
  try {
    assert.equal((await engine.search(search('🚀'))).hits.length, 0);
    await writeFile(join(root, 'oversized.md'), 'Z'.repeat(BOUNDS.fileBytes + 1));
    paths.add('oversized.md');
    engine.changed('oversized.md');
    await engine.whenIdle();
    assert.equal(engine.status().status, 'degraded');
    assert.equal((await engine.search(search('SSD'))).hits.length, 1);
    await assert.rejects(reader.read('oversized.md'), error('SOURCE_REJECTED'));
    assert.equal((await engine.search(search('SSD', { scope: [] }))).hits.length, 0);
    await assert.rejects(
      engine.search(
        search('SSD', {
          predicates: [{ key: 'version', valueType: 'number', value: Number.NaN, operator: 'eq' }],
        }),
      ),
      error('INVALID_REQUEST'),
    );
  } finally {
    await cleanup();
  }
});
test('equal-score repeated evidence stays ordered and distinct by canonical line/ID', async () => {
  const text = '# Repeated\nREQ-TST-10: same\nREQ-TST-10: same\n';
  const { engine, cleanup } = await setup({ 'same.md': text });
  try {
    const r = await engine.search(search('REQ-TST-10'));
    assert.equal(r.status, 'ok');
    assert.equal(r.hits.length, 2);
    assert.deepEqual(
      r.hits.map((h) => h.sourceLocators[0]!.lineStart),
      [2, 3],
    );
    const generation = engine.status().generationId;
    assert.ok(generation);
    assert.equal(new Set(r.hits.map((h) => h.sourceLocators[0]!.blockOrder)).size, 2);
  } finally {
    await cleanup();
  }
});

test('bounded per-source metadata/blocks reject pathological Markdown without execution', () => {
  const rootId = hash('synthetic-root');
  const tooManyLines = '\n'.repeat(BOUNDS.blocksPerSource + 1);
  assert.throws(
    () => parseMarkdown('long.md', Buffer.from(tooManyLines), rootId),
    error('SOURCE_LIMIT'),
  );
  const tooManyLinks = '[[a]] '.repeat(BOUNDS.wikiLinksPerBlock + 1);
  assert.throws(
    () => parseMarkdown('links.md', Buffer.from(tooManyLinks), rootId),
    error('SOURCE_LIMIT'),
  );
  const front = [
    '---',
    ...Array.from({ length: BOUNDS.propertiesPerSource + 1 }, (_, i) => 'a' + i + ': ' + i),
    '---',
    '# safe',
  ];
  const source = parseMarkdown('many.md', Buffer.from(front.join('\n')), rootId);
  assert.equal(source.extractionStatus, 'partial');
  assert.equal(source.properties.length, 0);
});
test('derived cache defaults outside Vault and is bound to Vault identity', async () => {
  const { root, reader, cleanup } = await setup();
  try {
    const path = privateIndexPath(root, reader.rootId, 'oks-synthetic-evidence');
    assert.equal(path.startsWith(root + '/'), false);
    assert.ok(path.includes(reader.rootId));
    assert.throws(
      () => privateIndexPath(root, reader.rootId, '../bad'),
      error('CACHE_PATH_INVALID'),
    );
    assert.throws(
      () => privateIndexPath(root, 'invalid', 'oks-synthetic-evidence'),
      error('CACHE_PATH_INVALID'),
    );
  } finally {
    await cleanup();
  }
});
test('event storm is coalesced into bounded full reconciliation', async () => {
  const { engine, cleanup } = await setup();
  try {
    engine.cancel();
    for (let i = 0; i < BOUNDS.sources + 200; i++) engine.changed('synthetic-' + i + '.md');
    engine.resume();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('SSD'))).hits.length, 1);
  } finally {
    await cleanup();
  }
});

test('missing packaged Web Worker asset fails closed; no inline parser fallback', async () => {
  assert.throws(
    () =>
      new WorkerMarkdownParser(
        join(process.cwd(), '.test-build', 'does-not-exist.js'),
        syntheticNodeWorkerPort,
      ),
    error('PARSER_ASSET_INVALID'),
  );
  const { root, reader, store, cleanup } = await setup();
  let fail: () => void = () => {};
  const broken: WorkerPort = {
    send: () => fail(),
    stop: () => {},
    onMessage: () => {},
    onError: (handler) => {
      fail = handler;
    },
  };
  const parser = new WorkerMarkdownParser(
    join(process.cwd(), '.test-build', 'standalone-worker.js'),
    () => broken,
  );
  const engine = new StandaloneEngine(reader, store, parser);
  try {
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    await engine.start();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().error, 'PARSER_FAILURE');
    assert.equal((await engine.search(search('GPU'))).hits.length, 0);
  } finally {
    await engine.close();
    await cleanup();
  }
});

test('generation hard quota blocks repeated interrupted commits without source deletion', async () => {
  const { root, reader, store, cleanup } = await setup();
  const original = await readFile(join(root, 'boreal.md'));
  try {
    for (let i = 0; i < 4; i++)
      await writeFile(
        join(store.dir, 'gen-' + i.toString(16).padStart(64, '0') + '.json'),
        'derived-orphan',
      );
    await assert.rejects(GenerationStore.open(store.dir, reader.rootId), error('INDEX_LIMIT'));
    assert.deepEqual(await readFile(join(root, 'boreal.md')), original);
  } finally {
    await cleanup();
  }
});

function asynchronousGate() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { entered, held, enter: () => enter(), release: () => release() };
}

test('B4: search pinned to generation A while B publishes across delayed real-file evidence read', async () => {
  const { root, paths, reader, engine, store, cleanup } = await setup({
    'a.md': '# A\nREQ-RACE-11: stable evidence\n',
  });
  const actualRead = reader.read.bind(reader);
  const gate = asynchronousGate();
  let held = false;
  try {
    const a = engine.status().generationId!;
    reader.read = async (path) => {
      if (path === 'a.md' && !held) {
        held = true;
        gate.enter();
        await gate.held;
      }
      return actualRead(path);
    };
    const oldSearch = engine.search(search('REQ-RACE-11'));
    await gate.entered;
    await writeFile(join(root, 'b.md'), '# B\nREQ-RACE-12: new evidence\n');
    paths.add('b.md');
    engine.changed('b.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    assert.notEqual(b, a);
    gate.release();
    const result = await oldSearch;
    assert.equal(result.indexGenerationId, a);
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0]?.indexGenerationId, a);
    assert.equal(result.hits[0]?.sourceSha256, hash('# A\nREQ-RACE-11: stable evidence\n'));
    assert.equal(result.status, 'degraded'); // Cannot claim A is still the current snapshot.
    const current = await engine.search(search('REQ-RACE-12'));
    assert.equal(current.status, 'ok');
    assert.equal(current.indexGenerationId, b);
    assert.equal(current.hits[0]?.indexGenerationId, b);
    assert.equal(
      (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
        ?.generationId,
      b,
    );
  } finally {
    gate.release();
    await cleanup();
  }
});

test('B5: actual CURRENT rename followed by EIO authenticates B, preserves PREVIOUS and permits next commit', async () => {
  const { root, engine, reader, store, cleanup } = await setup();
  const actualRename = fsPromises.rename;
  const a = engine.status().generationId!;
  let injected = false;
  let publication: string | null = null;
  const actualCommit = store.commit.bind(store);
  store.commit = async (...args) => {
    const outcome = await actualCommit(...args);
    publication = outcome.publication;
    return outcome;
  };
  let restarted: StandaloneEngine | null = null;
  try {
    (fsPromises as { rename: typeof actualRename }).rename = async (src, dst) => {
      await actualRename(src, dst);
      if (!injected && String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        throw Object.assign(new Error('synthetic post-rename EIO'), { code: 'EIO' });
      }
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(publication, 'rename-authenticated-after-error');
    const b = JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId as string;
    assert.notEqual(b, a);
    assert.equal(engine.status().generationId, b);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(engine.status().status, 'degraded');
    assert.equal((await engine.search(search('GPU'))).hits[0]?.indexGenerationId, b);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    assert.equal(
      (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
        ?.generationId,
      b,
    );
    (fsPromises as { rename: typeof actualRename }).rename = actualRename;
    restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    await restarted.whenIdle();
    assert.equal(restarted.status().generationId, b);
    await restarted.close();
    restarted = null;
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'NPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(engine.status().maintenanceWarning, null);
    assert.equal((await engine.search(search('NPU'))).hits.length, 1);
    assert.equal(
      (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
        ?.generationId,
      engine.status().generationId,
    );
  } finally {
    (fsPromises as { rename: typeof actualRename }).rename = actualRename;
    await restarted?.close();
    await cleanup();
  }
});

for (const action of ['cancel', 'unload'] as const) {
  test(`B5: ${action} after filesystem CURRENT rename but before EIO resolution is deferred and restart-safe`, async () => {
    const { root, engine, reader, store, cleanup } = await setup();
    const actualRename = fsPromises.rename;
    const gate = asynchronousGate();
    const a = engine.status().generationId!;
    let injected = false;
    let restart: StandaloneEngine | null = null;
    try {
      (fsPromises as { rename: typeof actualRename }).rename = async (src, dst) => {
        await actualRename(src, dst);
        if (!injected && String(dst) === join(store.dir, 'CURRENT')) {
          injected = true;
          gate.enter();
          await gate.held;
          throw Object.assign(new Error('synthetic uncertain rename EIO'), { code: 'EIO' });
        }
      };
      await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
      engine.changed('boreal.md');
      await gate.entered;
      const durableId = JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8'))
        .generationId as string;
      assert.notEqual(durableId, a);
      let closing: Promise<void> | null = null;
      if (action === 'cancel') assert.equal(engine.cancel(), false);
      else closing = engine.close();
      gate.release();
      if (closing) await closing;
      else await engine.whenIdle();
      assert.equal(engine.status().generationId, durableId);
      assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
      if (action === 'cancel') assert.equal(engine.status().error, 'CANCEL_DEFERRED');
      assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
      (fsPromises as { rename: typeof actualRename }).rename = actualRename;
      restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
      await restart.start();
      await restart.whenIdle();
      assert.equal(restart.status().generationId, durableId);
      assert.equal((await restart.search(search('GPU'))).hits.length, 1);
    } finally {
      gate.release();
      (fsPromises as { rename: typeof actualRename }).rename = actualRename;
      await restart?.close();
      await cleanup();
    }
  });
}

test('B5: unidentifiable CURRENT after ambiguous rename fails closed, PREVIOUS recovers on restart', async () => {
  const { root, engine, reader, store, cleanup } = await setup();
  const actualRename = fsPromises.rename;
  const a = engine.status().generationId!;
  let injected = false;
  let restart: StandaloneEngine | null = null;
  try {
    (fsPromises as { rename: typeof actualRename }).rename = async (src, dst) => {
      await actualRename(src, dst);
      if (!injected && String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        await writeFile(String(dst), '{ambiguous-corruption');
        throw Object.assign(new Error('synthetic uncertain outcome'), { code: 'EIO' });
      }
    };
    await writeFile(join(root, 'boreal.md'), FIXTURE.replace('SSD', 'GPU'));
    engine.changed('boreal.md');
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(engine.status().status, 'failed');
    assert.equal(engine.status().generationId, null);
    assert.equal(engine.status().error, 'INDEX_PUBLICATION_UNCERTAIN');
    assert.deepEqual((await engine.search(search('SSD'))).hits, []);
    await assert.rejects(
      store.commit(makeGeneration(reader.rootId, [])),
      error('INDEX_PUBLICATION_UNCERTAIN'),
    );
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    (fsPromises as { rename: typeof actualRename }).rename = actualRename;
    restart = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restart.start();
    assert.equal(restart.status().generationId, a); // authenticated rollback snapshot
    await restart.whenIdle(); // repairs CURRENT from sources
    assert.equal(restart.status().status, 'ready');
    assert.equal((await restart.search(search('GPU'))).hits.length, 1);
  } finally {
    (fsPromises as { rename: typeof actualRename }).rename = actualRename;
    await restart?.close();
    await cleanup();
  }
});

test('B6: missed create and missed modify with entirely new terms are diagnosed before false OK', async () => {
  const { root, paths, engine, cleanup } = await setup({ 'a.md': '# A\nREQ-BASE-01: base\n' });
  try {
    await writeFile(join(root, 'b.md'), '# B\nREQ-NEW-42: created without event\n');
    paths.add('b.md');
    const missedCreate = await engine.search(search('REQ-NEW-42'));
    assert.equal(missedCreate.status, 'degraded');
    assert.equal(missedCreate.error, 'RECONCILING');
    assert.equal(missedCreate.hits.length, 0);
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('REQ-NEW-42'))).hits.length, 1);
    await writeFile(join(root, 'a.md'), '# A\nREQ-EDIT-99: changed without event\n');
    const missedEdit = await engine.search(search('REQ-EDIT-99'));
    assert.equal(missedEdit.status, 'degraded');
    assert.equal(missedEdit.hits.length, 0);
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('REQ-EDIT-99'))).hits.length, 1);
    assert.equal((await engine.search(search('REQ-BASE-01'))).hits.length, 0);
  } finally {
    await cleanup();
  }
});

test('B6: missed rename/delete update authoritative path set and restore ready on reconciliation', async () => {
  const { root, paths, engine, cleanup } = await setup({ 'a.md': 'REQ-MOVE-34: source\n' });
  try {
    await rename(join(root, 'a.md'), join(root, 'moved.md'));
    paths.delete('a.md');
    paths.add('moved.md');
    const before = await engine.search(search('REQ-MOVE-34'));
    assert.equal(before.status, 'degraded');
    assert.equal(before.hits.length, 0);
    await engine.whenIdle();
    assert.equal((await engine.search(search('REQ-MOVE-34'))).hits[0]?.sourceId, 'moved.md');
    await rm(join(root, 'moved.md'));
    paths.delete('moved.md');
    const deleted = await engine.search(search('REQ-MOVE-34'));
    assert.equal(deleted.status, 'degraded');
    assert.equal(deleted.hits.length, 0);
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(engine.status().sources, 0);
    assert.equal((await engine.search(search('REQ-MOVE-34'))).hits.length, 0);
  } finally {
    await cleanup();
  }
});

test('P1.5 frequent searches use metadata hints while bounded full-content audit remains independent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oks-p15-audit-'));
  let now = 1_000;
  const paths = new Set(['a.md', 'b.md']);
  await writeFile(join(root, 'a.md'), 'AUDIT-A stable\n');
  await writeFile(join(root, 'b.md'), 'AUDIT-B stable\n');
  const reader = await BoundedVaultReader.open(root, () => [...paths]);
  const store = await GenerationStore.open(
    join(root, '.obsidian/plugins/oks-synthetic-evidence/index'),
    reader.rootId,
  );
  const engine = newEngine(reader, store, undefined, () => now);
  await engine.start();
  await engine.whenIdle();
  const actualRead = reader.read.bind(reader),
    reads = new Map<string, number>();
  reader.read = async (path) => {
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return actualRead(path);
  };
  try {
    now += 10_000;
    const frequent = await engine.search(search('AUDIT-A'));
    await engine.whenIdle();
    assert.equal(frequent.status, 'ok');
    assert.equal(reads.get('a.md'), 1, 'returned hit is live-rehashed');
    assert.equal(
      reads.get('b.md') ?? 0,
      0,
      'sub-30-second query does not start a corpus byte scan',
    );
    reads.clear();
    now += 20_001;
    const periodic = await engine.search(search('AUDIT-A'));
    await engine.whenIdle();
    assert.equal(periodic.status, 'degraded');
    assert.equal(periodic.error, 'RECONCILING');
    assert.ok(
      (reads.get('a.md') ?? 0) >= 2,
      'hit plus 30-second full audit authenticate the selected source',
    );
    assert.equal(reads.get('b.md'), 1, '30-second query-driven audit covers an unreturned source');
  } finally {
    reader.read = actualRead;
    await engine.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('P1.5 incremental publication rereads only the changed parsed source', async () => {
  const { root, reader, engine, cleanup } = await setup({
    'a.md': 'REQ-INCR-A: old\n',
    'b.md': 'REQ-INCR-B: stable\n',
    'c.md': 'REQ-INCR-C: stable\n',
  });
  const actualRead = reader.read.bind(reader),
    reads = new Map<string, number>();
  try {
    reader.read = async (path) => {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      return actualRead(path);
    };
    await writeFile(join(root, 'a.md'), 'REQ-INCR-A: changed\n');
    engine.changed('a.md');
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(reads.get('a.md'), 2, 'changed parsed source is read and reverified');
    assert.equal(
      reads.get('b.md') ?? 0,
      0,
      'unchanged source is not reread for another source update',
    );
    assert.equal(
      reads.get('c.md') ?? 0,
      0,
      'unchanged source is not reread for another source update',
    );
    assert.equal(
      (await engine.search(search('REQ-INCR-A'))).hits[0]?.originalExcerpt,
      'REQ-INCR-A: changed',
    );
  } finally {
    reader.read = actualRead;
    await cleanup();
  }
});

test('B6: restart reconciles event loss, no full content read for ordinary stable negative queries', async () => {
  const { root, paths, engine, reader, store, cleanup } = await setup({
    'a.md': 'REQ-ONE-11: initial\n',
  });
  let restarted: StandaloneEngine | null = null;
  const actualRead = reader.read.bind(reader);
  try {
    await writeFile(join(root, 'b.md'), 'REQ-TWO-12: missed\n');
    paths.add('b.md');
    restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    await restarted.whenIdle();
    assert.equal(restarted.status().sources, 2);
    assert.equal(restarted.status().status, 'ready');
    let reads = 0;
    reader.read = async (path) => {
      reads++;
      return actualRead(path);
    };
    const absent = await restarted.search(search('NONEXISTENT-ABC-999'));
    assert.equal(absent.status, 'ok');
    assert.equal(absent.hits.length, 0);
    assert.equal(reads, 0); // Only capped lstat hint verification, not content reads.
  } finally {
    reader.read = actualRead;
    await restarted?.close();
    await cleanup();
  }
});

for (const action of ['cancel', 'unload'] as const) {
  test(`B6: missed-event reconciliation ${action} before publication retains previous CURRENT`, async () => {
    const { root, reader, engine, store, cleanup } = await setup({
      'a.md': 'REQ-CANCEL-11: old\n',
    });
    const realRead = reader.read.bind(reader);
    const gate = asynchronousGate();
    let hold = false;
    try {
      const a = engine.status().generationId!;
      await writeFile(join(root, 'a.md'), 'REQ-CANCEL-22: new\n'); // No event.
      reader.read = async (path) => {
        if (!hold && path === 'a.md') {
          hold = true;
          gate.enter();
          await gate.held;
        }
        return realRead(path);
      };
      const found = await engine.search(search('REQ-CANCEL-22'));
      assert.equal(found.status, 'degraded');
      await gate.entered;
      let closing: Promise<void> | null = null;
      if (action === 'cancel') assert.equal(engine.cancel(), true);
      else closing = engine.close();
      gate.release();
      if (closing) await closing;
      else await engine.whenIdle();
      assert.equal(
        (await (await GenerationStore.open(store.dir, reader.rootId)).load()).generation
          ?.generationId,
        a,
      );
      assert.equal(engine.status().generationId, a);
      if (action === 'cancel') {
        reader.read = realRead;
        engine.resume();
        await engine.whenIdle();
        assert.equal(engine.status().status, 'ready');
        assert.equal((await engine.search(search('REQ-CANCEL-22'))).hits.length, 1);
      }
    } finally {
      gate.release();
      reader.read = realRead;
      await cleanup();
    }
  });
}

test('B6: bounded full-content audit repairs metadata-invisible edits without an unbounded timer', async () => {
  const { root, reader, store, cleanup } = await setup({ 'a.md': 'REQ-OLD-88: original\n' });
  let clock = 1_000_000;
  const engine = newEngine(
    reader,
    await GenerationStore.open(store.dir, reader.rootId),
    undefined,
    () => clock,
  );
  const realHints = reader.versionHints.bind(reader);
  try {
    await engine.start();
    await engine.whenIdle();
    const baseline = await realHints(['a.md']);
    await writeFile(join(root, 'a.md'), 'REQ-NEW-99: updated!\n');
    // Simulate an indistinguishable metadata snapshot, not merely a lost event.
    reader.versionHints = async () => baseline;
    assert.equal((await engine.search(search('REQ-NEW-99'))).hits.length, 0);
    assert.equal(engine.status().busy, false); // No background polling when idle.
    clock += 30_001;
    const pending = await engine.search(search('REQ-NEW-99'));
    assert.equal(pending.status, 'degraded');
    assert.equal(pending.error, 'RECONCILING');
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('REQ-NEW-99'))).hits.length, 1);
  } finally {
    reader.versionHints = realHints;
    await engine.close();
    await cleanup();
  }
});

test('B6: concurrent query storm does not repeatedly invalidate an already running reconciliation', async () => {
  const { root, reader, engine, cleanup } = await setup({ 'a.md': 'REQ-STORM-11: old\n' });
  const actualRead = reader.read.bind(reader);
  const gate = asynchronousGate();
  let blocked = false;
  try {
    await writeFile(join(root, 'a.md'), 'REQ-STORM-22: new\n');
    reader.read = async (path) => {
      if (!blocked && path === 'a.md') {
        blocked = true;
        gate.enter();
        await gate.held;
      }
      return actualRead(path);
    };
    const first = await engine.search(search('REQ-STORM-22'));
    assert.equal(first.status, 'degraded');
    await gate.entered;
    const concurrent = await Promise.all(
      Array.from({ length: 30 }, () => engine.search(search('REQ-STORM-22'))),
    );
    assert.ok(concurrent.every((result) => result.status === 'degraded'));
    gate.release();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal((await engine.search(search('REQ-STORM-22'))).hits.length, 1);
  } finally {
    gate.release();
    reader.read = actualRead;
    await cleanup();
  }
});

test('B7: search A fails closed after unauthenticated CURRENT publication B during gated source read', async () => {
  const { root, paths, reader, store, engine, cleanup } = await setup({
    'a.md': '# A\nREQ-B7-441: stable original evidence\n',
  });
  const realRead = reader.read.bind(reader);
  const realRename = fsPromises.rename;
  const gate = asynchronousGate();
  let held = false,
    injected = false;
  let restarted: StandaloneEngine | null = null;
  try {
    const a = engine.status().generationId!;
    reader.read = async (path) => {
      if (path === 'a.md' && !held) {
        held = true;
        gate.enter();
        await gate.held;
      }
      return realRead(path);
    };
    const pendingSearch = engine.search(search('REQ-B7-441'));
    await gate.entered;
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      await realRename(src, dst);
      if (!injected && String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        await writeFile(String(dst), '{not-authenticated');
        throw Object.assign(new Error('EIO after physical rename'), { code: 'EIO' });
      }
    };
    await writeFile(join(root, 'b.md'), '# B\nREQ-B7-442: new evidence\n');
    paths.add('b.md');
    engine.changed('b.md');
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(engine.status().error, 'INDEX_PUBLICATION_UNCERTAIN');
    assert.equal(engine.status().generationId, null);
    gate.release();
    const result = await pendingSearch;
    assert.equal(result.status, 'failed');
    assert.equal(result.error, 'INDEX_PUBLICATION_UNCERTAIN');
    assert.equal(result.indexGenerationId, null);
    assert.equal(result.capabilityReadiness.lexical, 'unavailable');
    assert.equal(result.executedMode, 'none');
    assert.deepEqual(result.hits, []);
    assert.equal((await engine.search(search('REQ-B7-441'))).hits.length, 0);
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    assert.equal(restarted.status().generationId, a);
    await restarted.whenIdle();
    assert.equal(restarted.status().status, 'ready');
    assert.equal((await restarted.search(search('REQ-B7-442'))).hits.length, 1);
  } finally {
    gate.release();
    reader.read = realRead;
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await restarted?.close();
    await cleanup();
  }
});

test('B7: in-flight evidence search cannot return hits after unload', async () => {
  const { reader, engine, cleanup } = await setup({ 'a.md': 'REQ-B7-UNLOAD-11: original\n' });
  const actualRead = reader.read.bind(reader);
  const gate = asynchronousGate();
  let held = false;
  try {
    reader.read = async (path) => {
      if (path === 'a.md' && !held) {
        held = true;
        gate.enter();
        await gate.held;
      }
      return actualRead(path);
    };
    const searchInFlight = engine.search(search('REQ-B7-UNLOAD-11'));
    await gate.entered;
    await engine.close();
    gate.release();
    const result = await searchInFlight;
    assert.equal(result.status, 'failed');
    assert.equal(result.error, 'LIFECYCLE_INVALID');
    assert.equal(result.indexGenerationId, null);
    assert.deepEqual(result.hits, []);
  } finally {
    gate.release();
    reader.read = actualRead;
    await cleanup();
  }
});

test('B8: rejected CURRENT C preserves PREVIOUS=A, and B corruption recovers A', async () => {
  const { root, reader, store, engine, cleanup } = await setup({
    'a.md': 'REQ-B8-A: original A\n',
  });
  const realRename = fsPromises.rename;
  let restarted: StandaloneEngine | null = null;
  let injected = false;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'a.md'), 'REQ-B8-B: committed B\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    assert.notEqual(b, a);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (String(dst) === join(store.dir, 'CURRENT')) {
        injected = true;
        throw Object.assign(new Error('rename rejected before filesystem mutation'), {
          code: 'EACCES',
        });
      }
      return realRename(src, dst);
    };
    await writeFile(join(root, 'a.md'), 'REQ-B8-C: rejected C\n');
    engine.changed('a.md');
    await engine.whenIdle();
    assert.equal(injected, true);
    assert.equal(engine.status().generationId, b);
    assert.equal(engine.status().status, 'degraded');
    assert.equal(JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId, b);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    assert.equal(
      JSON.parse(await readFile(join(store.dir, 'INFLIGHT_PREVIOUS'), 'utf8')).generationId,
      b,
    );
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await writeFile(join(store.dir, 'gen-' + b + '.json'), '{damaged-generation');
    const recovery = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(recovery.recovered, true);
    assert.equal(recovery.error, 'INDEX_CORRUPT');
    assert.equal(recovery.generation?.generationId, a);
    // The fallback must be usable by a real restarted engine: a stale
    // in-flight pointer to damaged B must not prevent repairing CURRENT=A.
    await writeFile(join(root, 'a.md'), 'REQ-B8-A: original A\n');
    await engine.close();
    restarted = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await restarted.start();
    await restarted.whenIdle();
    assert.equal(restarted.status().status, 'ready');
    assert.equal(restarted.status().generationId, a);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId, a);
    assert.equal((await restarted.search(search('REQ-B8-A'))).hits.length, 1);
  } finally {
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await restarted?.close();
    await cleanup();
  }
});

test('B8: malformed stale INFLIGHT pointer cannot destroy authenticated PREVIOUS', async () => {
  const { root, store, engine, cleanup } = await setup({ 'a.md': 'REQ-B8-OLD: original A\n' });
  try {
    await writeFile(join(root, 'a.md'), 'REQ-B8-MIDDLE: committed B\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    const a = JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId;
    await writeFile(join(store.dir, 'INFLIGHT_PREVIOUS'), '{malformed-inflight');
    await writeFile(join(root, 'a.md'), 'REQ-B8-NEW: committed C\n');
    engine.changed('a.md');
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.notEqual(engine.status().generationId, b);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, b);
    assert.notEqual(b, a);
    assert.equal((await engine.search(search('REQ-B8-NEW'))).hits.length, 1);
  } finally {
    await cleanup();
  }
});

test('B8: cancel before CURRENT rename keeps PREVIOUS=A despite durable in-flight B', async () => {
  const { root, store, engine, cleanup } = await setup({ 'a.md': 'REQ-B8-A: baseline\n' });
  const realRename = fsPromises.rename;
  const gate = asynchronousGate();
  let held = false;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'a.md'), 'REQ-B8-B: committed\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      await realRename(src, dst);
      if (!held && String(dst) === join(store.dir, 'INFLIGHT_PREVIOUS')) {
        held = true;
        gate.enter();
        await gate.held;
      }
    };
    await writeFile(join(root, 'a.md'), 'REQ-B8-C: canceled\n');
    engine.changed('a.md');
    await gate.entered;
    assert.equal(engine.cancel(), true);
    gate.release();
    await engine.whenIdle();
    assert.equal(engine.status().generationId, b);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId, b);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
  } finally {
    gate.release();
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await cleanup();
  }
});

test('B8: crash after CURRENT but before PREVIOUS finalization recovers from INFLIGHT_PREVIOUS', async () => {
  const { root, reader, store, engine, cleanup } = await setup({ 'a.md': 'REQ-B8-A: original\n' });
  const realRename = fsPromises.rename;
  let injected = false;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'a.md'), 'REQ-B8-B: committed\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (!injected && String(dst) === join(store.dir, 'PREVIOUS')) {
        injected = true;
        throw Object.assign(new Error('PREVIOUS publication EACCES'), { code: 'EACCES' });
      }
      return realRename(src, dst);
    };
    await writeFile(join(root, 'a.md'), 'REQ-B8-C: committed but rollback update failed\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const c = engine.status().generationId!;
    assert.equal(injected, true);
    assert.notEqual(c, b);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId, c);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    assert.equal(
      JSON.parse(await readFile(join(store.dir, 'INFLIGHT_PREVIOUS'), 'utf8')).generationId,
      b,
    );
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await writeFile(join(store.dir, 'gen-' + c + '.json'), '{corrupt-current-generation');
    const recovered = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, b);
  } finally {
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await cleanup();
  }
});

test('B8: next failed publication repairs an older pending rollback before replacing in-flight slot', async () => {
  const { root, reader, store, engine, cleanup } = await setup({ 'a.md': 'REQ-B8-A: original\n' });
  const realRename = fsPromises.rename;
  let injectedPrev = false,
    injectedCurrent = false;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'a.md'), 'REQ-B8-B: committed\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (!injectedPrev && String(dst) === join(store.dir, 'PREVIOUS')) {
        injectedPrev = true;
        throw Object.assign(new Error('PREVIOUS finalize EACCES'), { code: 'EACCES' });
      }
      return realRename(src, dst);
    };
    await writeFile(join(root, 'a.md'), 'REQ-B8-C: published\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const c = engine.status().generationId!;
    assert.equal(injectedPrev, true);
    assert.equal(engine.status().maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    (fsPromises as { rename: typeof realRename }).rename = async (src, dst) => {
      if (!injectedCurrent && String(dst) === join(store.dir, 'CURRENT')) {
        injectedCurrent = true;
        throw Object.assign(new Error('next CURRENT rename EACCES'), { code: 'EACCES' });
      }
      return realRename(src, dst);
    };
    await writeFile(join(root, 'a.md'), 'REQ-B8-D: rejected\n');
    engine.changed('a.md');
    await engine.whenIdle();
    assert.equal(injectedCurrent, true);
    assert.equal(engine.status().generationId, c);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, b);
    assert.equal(
      JSON.parse(await readFile(join(store.dir, 'INFLIGHT_PREVIOUS'), 'utf8')).generationId,
      c,
    );
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await writeFile(join(store.dir, 'gen-' + c + '.json'), '{corrupted-current');
    const recovered = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, b);
  } finally {
    (fsPromises as { rename: typeof realRename }).rename = realRename;
    await cleanup();
  }
});

test('B8: repairing a corrupted CURRENT from INFLIGHT at unchanged B must retain older A rollback', async () => {
  const original = 'REQ-B8-A: oldest\n';
  const committed = 'REQ-B8-B: published\n';
  const { root, reader, store, engine, cleanup } = await setup({ 'a.md': original });
  const renameActual = fsPromises.rename;
  let reopened: StandaloneEngine | null = null;
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'a.md'), committed);
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    assert.notEqual(a, b);
    (fsPromises as { rename: typeof renameActual }).rename = async (src, dst) => {
      if (String(dst) === join(store.dir, 'CURRENT'))
        throw Object.assign(new Error('synthetic rejected C'), { code: 'EACCES' });
      return renameActual(src, dst);
    };
    await writeFile(join(root, 'a.md'), 'REQ-B8-C: rejected\n');
    engine.changed('a.md');
    await engine.whenIdle();
    (fsPromises as { rename: typeof renameActual }).rename = renameActual;
    await writeFile(join(root, 'a.md'), committed); // B source remains authoritative after rejected C.
    await engine.close();
    await writeFile(join(store.dir, 'CURRENT'), '{broken-pointer');
    reopened = newEngine(reader, await GenerationStore.open(store.dir, reader.rootId));
    await reopened.start();
    assert.equal(reopened.status().generationId, b);
    await reopened.whenIdle(); // Repair identical B generation pointer; not a logical new publication.
    assert.equal(reopened.status().status, 'ready');
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    await writeFile(join(store.dir, 'gen-' + b + '.json'), '{damaged-b');
    const rollback = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(rollback.recovered, true);
    assert.equal(rollback.generation?.generationId, a);
  } finally {
    (fsPromises as { rename: typeof renameActual }).rename = renameActual;
    await reopened?.close();
    await cleanup();
  }
});

test('B8: corrupt predecessor generation before C must not erase the last valid PREVIOUS=A', async () => {
  const { root, reader, store, engine, cleanup } = await setup({ 'a.md': 'REQ-OLD-A: original\n' });
  try {
    const a = engine.status().generationId!;
    await writeFile(join(root, 'a.md'), 'REQ-NEW-B: version B\n');
    engine.changed('a.md');
    await engine.whenIdle();
    const b = engine.status().generationId!;
    assert.notEqual(a, b);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    await writeFile(join(store.dir, 'gen-' + b + '.json'), '{damaged-generation');
    await writeFile(join(root, 'a.md'), 'REQ-NEW-C: version C\n');
    engine.changed('a.md');
    await engine.whenIdle();
    assert.equal(engine.status().status, 'degraded');
    assert.equal(engine.status().generationId, b);
    assert.equal(engine.status().error, 'INDEX_CORRUPT');
    assert.equal(JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId, a);
    assert.equal(JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId, b);
    const reopened = await (await GenerationStore.open(store.dir, reader.rootId)).load();
    assert.equal(reopened.recovered, true);
    assert.equal(reopened.generation?.generationId, a);
  } finally {
    await cleanup();
  }
});

test('06H.2-A1: exact editor coordinates across Unicode and original LF/CRLF/CR delimiters', async () => {
  const { mapEditorRange, verifyOriginalRange } =
    await import('../plugin/src/standalone/selection-range');
  for (const newline of ['\n', '\r\n', '\r']) {
    const original = ['α🚀e\u0301', 'selected line', ''].join(newline);
    const raw = Buffer.from(original);
    const editor = original.replace(/\r\n|\r/g, '\n');
    const selection = {
      sourceId: 'note.md',
      sourceSha256: hash(raw),
      editorText: editor,
      anchor: { line: 2, utf16Column: 0 },
      head: { line: 0, utf16Column: 3 },
    };
    const range = mapEditorRange(selection, raw);
    const expected = Buffer.byteLength('α🚀');
    assert.deepEqual(range, {
      sourceId: 'note.md',
      sourceSha256: hash(raw),
      byteStart: expected,
      byteEnd: raw.length,
      charStart: 2,
      charEnd: [...original].length,
    });
    assert.ok(Object.isFrozen(range));
    assert.deepEqual(
      mapEditorRange({ ...selection, anchor: selection.head, head: selection.anchor }, raw),
      range,
    );
    verifyOriginalRange(range, raw);
    const firstLineEnd = mapEditorRange(
      { ...selection, anchor: { line: 0, utf16Column: 0 }, head: { line: 0, utf16Column: 5 } },
      raw,
    );
    assert.equal(firstLineEnd.byteEnd, Buffer.byteLength('α🚀e\u0301'));
    assert.equal(firstLineEnd.charEnd, 4);
    const nextLine = mapEditorRange(
      { ...selection, anchor: { line: 0, utf16Column: 5 }, head: { line: 1, utf16Column: 0 } },
      raw,
    );
    assert.equal(nextLine.byteEnd - nextLine.byteStart, Buffer.byteLength(newline));
    assert.equal(nextLine.charEnd - nextLine.charStart, newline.length);
    assert.throws(
      () => mapEditorRange({ ...selection, head: { line: 0, utf16Column: 2 } }, raw),
      error('INVALID_REQUEST'),
    );
    assert.throws(
      () => mapEditorRange({ ...selection, head: selection.anchor }, raw),
      error('INVALID_REQUEST'),
    );
    assert.throws(
      () => mapEditorRange({ ...selection, head: { line: 0, utf16Column: 6 } }, raw),
      error('INVALID_REQUEST'),
    );
    assert.throws(
      () => mapEditorRange({ ...selection, head: { line: 3, utf16Column: 0 } }, raw),
      error('INVALID_REQUEST'),
    );
    assert.throws(
      () => mapEditorRange({ ...selection, editorText: editor + ' unsaved' }, raw),
      error('SOURCE_STALE'),
    );
    assert.throws(
      () => mapEditorRange({ ...selection, editorText: editor.normalize('NFC') }, raw),
      error('SOURCE_STALE'),
    );
    assert.throws(
      () => mapEditorRange({ ...selection, sourceSha256: hash('other') }, raw),
      error('SOURCE_STALE'),
    );
    assert.throws(
      () => verifyOriginalRange({ ...range, charStart: 1 }, raw),
      error('INVALID_REQUEST'),
    );
    assert.throws(
      () => verifyOriginalRange({ ...range, byteStart: 3, charStart: 1 }, raw),
      error('INVALID_REQUEST'),
    );
    if (newline === '\r\n')
      assert.throws(
        () =>
          verifyOriginalRange(
            { ...nextLine, byteEnd: nextLine.byteEnd - 1, charEnd: nextLine.charEnd - 1 },
            raw,
          ),
        error('INVALID_REQUEST'),
      );
  }
  for (const raw of [Buffer.from([0xff]), Buffer.from('\ufeffx'), Buffer.from('x\0')]) {
    assert.throws(
      () =>
        mapEditorRange(
          {
            sourceId: 'note.md',
            sourceSha256: hash(raw),
            editorText: 'x',
            anchor: { line: 0, utf16Column: 0 },
            head: { line: 0, utf16Column: 1 },
          },
          raw,
        ),
      error('INVALID_UTF8'),
    );
  }
});
test('06H.2-A1: selected range filters before Top-K and excludes inherited heading and Properties context', async () => {
  const { mapEditorRange } = await import('../plugin/src/standalone/selection-range');
  const text = [
    '---',
    'secret: private',
    '---',
    '# forbidden',
    'needle needle needle',
    'needle allowed',
    'needle partial',
    '',
  ].join('\r\n');
  const raw = Buffer.from(text);
  const { engine, cleanup } = await setup({
    'selected.md': text,
    'other.md': 'needle needle needle needle',
  });
  try {
    const range = mapEditorRange(
      {
        sourceId: 'selected.md',
        sourceSha256: hash(raw),
        editorText: text.replace(/\r\n/g, '\n'),
        anchor: { line: 5, utf16Column: 0 },
        head: { line: 6, utf16Column: 6 },
      },
      raw,
    );
    const options = { range, scope: ['selected.md'], limit: 1 };
    for (const matchMode of ['terms', 'literal'] as const) {
      const result = await engine.search(search('needle', { ...options, matchMode }));
      assert.equal(result.status, 'ok');
      assert.deepEqual(
        result.hits.map((h) => h.originalExcerpt),
        ['needle allowed'],
      );
      assert.deepEqual(result.hits[0]!.headings, []);
      assert.deepEqual(result.hits[0]!.properties, []);
      assert.equal(result.hits[0]!.rank, 1);
      assert.equal(result.hits[0]!.sourceId, 'selected.md');
    }
    assert.ok((await engine.search(search('forbidden'))).hits.length > 0);
    assert.deepEqual((await engine.search(search('forbidden', options))).hits, []);
    assert.deepEqual((await engine.search(search('partial', options))).hits, []);
    assert.equal(
      (
        await engine.search(
          search('needle', {
            ...options,
            predicates: [{ key: 'secret', valueType: 'string', value: 'private', operator: 'eq' }],
          }),
        )
      ).hits.length,
      1,
    );
    assert.deepEqual(
      (
        await engine.search(
          search('needle', {
            ...options,
            predicates: [{ key: 'secret', valueType: 'string', value: 'wrong', operator: 'eq' }],
          }),
        )
      ).hits,
      [],
    );
    for (const overrides of [
      { scope: [] },
      { scope: ['other.md'] },
      { scope: ['selected.md', 'other.md'] },
      { scope: undefined },
      { requestedMode: 'dense' as const },
      { requestedMode: 'hybrid' as const },
      { range: { ...range, byteEnd: range.byteStart } },
      { range: { ...range, charStart: -1 } },
      { range: { ...range, extra: true } },
    ]) {
      await assert.rejects(
        engine.search(search('needle', { ...options, ...overrides })),
        error('INVALID_REQUEST'),
      );
    }
    await assert.rejects(
      engine.search(
        search('', {
          ...options,
          predicates: [{ key: 'secret', valueType: 'string', value: 'private', operator: 'eq' }],
        }),
      ),
      error('INVALID_REQUEST'),
    );
    const stale = await engine.search(
      search('absent', { ...options, range: { ...range, sourceSha256: hash('different') } }),
    );
    assert.equal(stale.status, 'failed');
    assert.equal(stale.error, 'SOURCE_STALE');
    assert.deepEqual(stale.hits, []);
  } finally {
    await cleanup();
  }
});
test('06H.2-A1: selected source reauthenticated on zero hits, and caller cannot mutate scope in flight', async () => {
  const { mapEditorRange } = await import('../plugin/src/standalone/selection-range');
  const text = 'outside\nneedle allowed\n';
  const raw = Buffer.from(text);
  const { engine, reader, cleanup } = await setup({
    'selected.md': text,
    'other.md': 'needle outside',
  });
  const read = reader.read.bind(reader);
  try {
    const range = mapEditorRange(
      {
        sourceId: 'selected.md',
        sourceSha256: hash(raw),
        editorText: text,
        anchor: { line: 1, utf16Column: 0 },
        head: { line: 2, utf16Column: 0 },
      },
      raw,
    );
    const req = search('needle', { range: { ...range }, scope: ['selected.md'] });
    const result = engine.search(req);
    req.scope![0] = 'other.md';
    req.range!.sourceId = 'other.md';
    assert.deepEqual(
      (await result).hits.map((h) => h.originalExcerpt),
      ['needle allowed'],
    );
    let reads = 0;
    reader.read = async (path) =>
      path === 'selected.md' && ++reads === 2 ? Buffer.from('changed') : read(path);
    const changed = await engine.search(search('not-present', { range, scope: ['selected.md'] }));
    assert.equal(changed.status, 'failed');
    assert.equal(changed.error, 'SOURCE_STALE');
    assert.deepEqual(changed.hits, []);
  } finally {
    reader.read = read;
    await cleanup();
  }
});

test('06H.2-A2a: all explicit selectors share canonical versioned membership', async () => {
  const { mapEditorRange } = await import('../plugin/src/standalone/selection-range');
  const files = {
    'folder/a.md': '---\nteam: red\n---\nneedle alpha\n',
    'folder/sub/b.md': '---\nteam: blue\n---\nneedle beta\n',
    'folder2/c.md': '---\nteam: red\n---\nneedle outside #chosen\n',
    'folder/empty.md': '',
    'partial.md': '    needle partial\n',
  };
  const { engine, cleanup } = await setup(files);
  const signal = new AbortController().signal;
  const scope = async (selector: unknown) => engine.captureChatScope(selector, signal);
  const query = { requestId: 'chat-scope', query: 'needle', limit: 10 };
  const ids = (lease: Awaited<ReturnType<typeof scope>>) =>
    lease.snapshot.sources.map((s) => s.sourceId);
  try {
    const all = await scope({ mode: 'vault-wide' });
    assert.deepEqual(ids(all), ['folder/a.md', 'folder/sub/b.md', 'folder2/c.md', 'partial.md']);
    assert.deepEqual(all.snapshot.coverage, {
      eligible: 4,
      excluded: 1,
      partial: 1,
      unsupported: 'unknown',
    });
    assert.ok(
      Object.isFrozen(all.snapshot) &&
        Object.isFrozen(all.snapshot.sources) &&
        Object.isFrozen(all.snapshot.sources[0]),
    );
    assert.deepEqual((await all.search(query)).hits.map((h) => h.sourceId).sort(), ids(all));
    const active = await scope({ mode: 'selected', kind: 'active-note', sourceId: 'folder/a.md' });
    assert.deepEqual(ids(active), ['folder/a.md']);
    const folder = await scope({ mode: 'selected', kind: 'folder', path: 'folder' });
    assert.deepEqual(ids(folder), ['folder/a.md', 'folder/sub/b.md']);
    assert.equal(folder.snapshot.coverage.excluded, 1);
    assert.deepEqual((await folder.search(query)).hits.map((h) => h.sourceId).sort(), ids(folder));
    const explicitInput = {
      mode: 'selected',
      kind: 'files',
      sourceIds: ['folder2/c.md', 'folder/a.md'],
    };
    const selectedPromise = scope(explicitInput);
    explicitInput.sourceIds[0] = 'folder/sub/b.md';
    const selected = await selectedPromise;
    assert.deepEqual(ids(selected), ['folder/a.md', 'folder2/c.md']);
    const results = await scope({
      mode: 'selected',
      kind: 'applied-results',
      sources: [{ sourceId: 'folder/sub/b.md', sourceSha256: hash(files['folder/sub/b.md']) }],
    });
    assert.deepEqual(ids(results), ['folder/sub/b.md']);
    const properties = await scope({
      mode: 'selected',
      kind: 'properties',
      predicates: [{ key: 'team', valueType: 'string', value: 'red', operator: 'eq' }],
    });
    assert.deepEqual(ids(properties), ['folder/a.md', 'folder2/c.md']);
    assert.deepEqual(
      (await properties.search(query)).hits.map((h) => h.sourceId).sort(),
      ids(properties),
    );
    const metadata = await scope({
      mode: 'selected',
      kind: 'properties',
      predicates: [],
      metadata: { tag: 'chosen' },
    });
    assert.deepEqual(ids(metadata), ['folder2/c.md']);
    const raw = Buffer.from(files['folder/a.md']);
    const range = mapEditorRange(
      {
        sourceId: 'folder/a.md',
        sourceSha256: hash(raw),
        editorText: raw.toString(),
        anchor: { line: 3, utf16Column: 0 },
        head: { line: 4, utf16Column: 0 },
      },
      raw,
    );
    const editor = await scope({ mode: 'selected', kind: 'editor-selection', range });
    const result = await editor.search(query);
    assert.deepEqual(
      result.hits.map((h) => h.originalExcerpt),
      ['needle alpha'],
    );
    assert.deepEqual(result.hits[0]!.properties, []);
    await assert.rejects(
      editor.search({ ...query, scope: ['folder2/c.md'] } as typeof query),
      error('SCOPE_INVALID'),
    );
    await assert.rejects(properties.search({ ...query, query: '' }), error('SCOPE_INVALID'));
  } finally {
    await cleanup();
  }
});

test('06H.2-A2a: strict selectors reject missing, empty, unknown and stale membership', async () => {
  const { engine, cleanup } = await setup({ 'a.md': 'needle', 'empty.md': '' });
  const scope = (selector: unknown) =>
    engine.captureChatScope(selector, new AbortController().signal);
  try {
    for (const selector of [
      undefined,
      { mode: 'vault-wide', sourceIds: [] },
      { mode: 'selected', kind: 'unknown' },
      { mode: 'selected', kind: 'folder', path: '' },
      { mode: 'selected', kind: 'files', sourceIds: ['a.md', 'a.md'] },
      { mode: 'selected', kind: 'files', sourceIds: ['file.pdf'] },
      { mode: 'selected', kind: 'files', sourceIds: new Array(1) },
      { mode: 'selected', kind: 'applied-results', sources: new Array(1) },
      { mode: 'selected', kind: 'properties', predicates: new Array(1) },
      { mode: 'selected', kind: 'properties', predicates: [] },
    ])
      await assert.rejects(scope(selector), error('SCOPE_INVALID'));
    for (const selector of [
      { mode: 'selected', kind: 'files', sourceIds: [] },
      { mode: 'selected', kind: 'folder', path: 'missing' },
      { mode: 'selected', kind: 'applied-results', sources: [] },
    ])
      await assert.rejects(scope(selector), error('SCOPE_EMPTY'));
    await assert.rejects(
      scope({ mode: 'selected', kind: 'active-note', sourceId: 'empty.md' }),
      error('SCOPE_UNSUPPORTED'),
    );
    await assert.rejects(
      scope({ mode: 'selected', kind: 'files', sourceIds: ['a.md', 'missing.md'] }),
      error('SCOPE_CHANGED'),
    );
    await assert.rejects(
      scope({
        mode: 'selected',
        kind: 'applied-results',
        sources: [{ sourceId: 'a.md', sourceSha256: hash('stale') }],
      }),
      error('SCOPE_CHANGED'),
    );
  } finally {
    await cleanup();
  }
});
test('06H.2-A2a: missed membership and excluded-source edits retire leases, even after restoration', async () => {
  const { engine, root, paths, cleanup } = await setup({
    'folder/a.md': '---\nteam: red\n---\nneedle\n',
    'folder/b.md': '---\nteam: blue\n---\nother\n',
    'outside.md': 'needle',
  });
  try {
    const signal = new AbortController().signal;
    const props = await engine.captureChatScope(
      {
        mode: 'selected',
        kind: 'properties',
        predicates: [{ key: 'team', valueType: 'string', value: 'red', operator: 'eq' }],
      },
      signal,
    );
    await writeFile(join(root, 'folder/b.md'), '---\nteam: red\n---\nother\n');
    await assert.rejects(props.verify(), error('SCOPE_CHANGED'));
    assert.equal(props.current(), false);
    await writeFile(join(root, 'folder/b.md'), '---\nteam: blue\n---\nother\n');
    await assert.rejects(props.verify(), error('SCOPE_CHANGED'));
    const folder = await engine.captureChatScope(
      { mode: 'selected', kind: 'folder', path: 'folder' },
      signal,
    );
    paths.delete('folder/b.md');
    await assert.rejects(folder.verify(), error('SCOPE_CHANGED'));
    paths.add('folder/b.md');
    await assert.rejects(folder.verify(), error('SCOPE_CHANGED'));
    const cancelled = new AbortController();
    const lease = await engine.captureChatScope(
      { mode: 'selected', kind: 'active-note', sourceId: 'folder/a.md' },
      cancelled.signal,
    );
    cancelled.abort();
    assert.equal(lease.current(), false);
    await assert.rejects(
      lease.search({ requestId: 'cancelled', query: 'needle', limit: 1 }),
      error('CANCELLED'),
    );
  } finally {
    await cleanup();
  }
});

test('06H.2-A2a: in-flight verification fails closed after source revision change or concurrent admission', async () => {
  const { engine, reader, cleanup } = await setup({ 'a.md': 'needle', 'b.md': 'other' });
  const original = reader.read.bind(reader);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    started = new Promise<void>((resolve) => (entered = resolve));
  try {
    const lease = await engine.captureChatScope(
      { mode: 'selected', kind: 'active-note', sourceId: 'a.md' },
      new AbortController().signal,
    );
    reader.read = async (path) => {
      if (path === 'a.md') {
        entered();
        await gate;
      }
      return original(path);
    };
    const pending = lease.verify();
    await started;
    await assert.rejects(
      lease.search({ requestId: 'busy', query: 'needle', limit: 1 }),
      error('BUSY'),
    );
    await assert.rejects(lease.verify(), error('BUSY'));
    engine.changed('a.md');
    release();
    await assert.rejects(pending, error('SCOPE_CHANGED'));
    assert.equal(lease.current(), false);
    reader.read = original;
    await engine.whenIdle();
    await assert.rejects(lease.verify(), error('SCOPE_CHANGED'));
  } finally {
    release();
    reader.read = original;
    await cleanup();
  }
});

test('06H.2-A2a: direct ranged search rejects a readable source removed from current membership', async () => {
  const { mapEditorRange } = await import('../plugin/src/standalone/selection-range');
  const raw = Buffer.from('needle');
  const { engine, reader, paths, cleanup } = await setup({ 'a.md': raw.toString() });
  const read = reader.read.bind(reader);
  try {
    const range = mapEditorRange(
      {
        sourceId: 'a.md',
        sourceSha256: hash(raw),
        editorText: raw.toString(),
        anchor: { line: 0, utf16Column: 0 },
        head: { line: 0, utf16Column: 6 },
      },
      raw,
    );
    let first = true;
    reader.read = async (path) => {
      const bytes = await read(path);
      if (first) {
        first = false;
        paths.delete('a.md');
      }
      return bytes;
    };
    const response = await engine.search(search('needle', { range, scope: ['a.md'] }));
    assert.equal(response.status, 'failed');
    assert.equal(response.error, 'SOURCE_STALE');
    assert.deepEqual(response.hits, []);
  } finally {
    reader.read = read;
    await cleanup();
  }
});

test('POLICY.2b local preview shares the existing worker, original-byte proof and source revision fence', async () => {
  const f = await setup({ 'note.md': '---\nllm_processing: private\n---\n# synthetic' });
  try {
    const path = 'note.md',
      before = await readFile(join(f.root, path));
    const proof = await f.engine.previewPolicyMetadata(path, () => true);
    assert.equal(proof.sha256, hash(before));
    assert.equal(proof.state, 'private');
    await assert.rejects(
      f.engine.previewPolicyMetadata(path, () => false),
      /SOURCE_CHANGED/,
    );
    let calls = 0;
    await assert.rejects(
      f.engine.previewPolicyMetadata(path, () => {
        if (++calls === 2) f.engine.changed(path);
        return true;
      }),
      /SOURCE_CHANGED/,
    );
    await f.engine.whenIdle();
    assert.deepEqual(await readFile(join(f.root, path)), before);
    const response = await f.engine.search(search('synthetic'));
    assert.equal(response.hits.length > 0, true);
  } finally {
    await f.cleanup();
  }
});

test('POLICY.2b expired preview retains physical slot and cannot publish late proof', async (t) => {
  const f = await setup({ 'note.md': '# synthetic' });
  const original = f.reader.read.bind(f.reader);
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (release = r));
  try {
    f.reader.read = async (path) => {
      entered();
      await gate;
      return original(path);
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = f.engine.previewPolicyMetadata('note.md', () => true);
    const expired = assert.rejects(pending, /PARSER_TIMEOUT/);
    await started;
    t.mock.timers.tick(5000);
    await expired;
    await assert.rejects(
      f.engine.previewPolicyMetadata('note.md', () => true),
      /PARSER_BUSY/,
    );
    t.mock.timers.reset();
    release();
    f.reader.read = original;
    await f.engine.whenIdle();
    const proof = await f.engine.previewPolicyMetadata('note.md', () => true);
    assert.equal(proof.sha256, hash(Buffer.from('# synthetic')));
  } finally {
    t.mock.timers.reset();
    release();
    f.reader.read = original;
    await f.cleanup();
  }
});

for (const first of ['incremental', 'full'] as const) {
  test(
    '06UX-INDEX.1 preserves superseded ' +
      first +
      ' work across unrelated events without query repair',
    async () => {
      const { root, reader, store, engine, cleanup } = await setup({
        'a.md': 'REQ-OLD-A: first\n',
        'b.md': 'REQ-OLD-B: second\n',
        'c.md': 'REQ-STABLE-C: stable\n',
      });
      const actualRead = reader.read.bind(reader),
        gate = asynchronousGate();
      let held = false;
      try {
        const before = engine.status().generationId;
        await writeFile(join(root, 'a.md'), 'REQ-NEW-A: first revised\n');
        reader.read = async (path) => {
          if (!held && path === 'a.md') {
            held = true;
            gate.enter();
            await gate.held;
          }
          return actualRead(path);
        };
        if (first === 'full') engine.reconcile();
        else engine.changed('a.md');
        await gate.entered;
        await writeFile(join(root, 'b.md'), 'REQ-NEW-B: second revised\n');
        engine.changed('b.md');
        gate.release();
        await engine.whenIdle();
        // Do not issue a query until the durable state is verified: query repair
        // must not conceal loss of the earlier dirty work.
        assert.equal(engine.status().status, 'ready');
        assert.equal(engine.status().busy, false);
        const generation = (await store.load()).generation!;
        assert.notEqual(generation.generationId, before);
        assert.equal(generation.generationId, engine.status().generationId);
        assert.deepEqual(
          generation.documents.map((d) => [d.sourceId, d.sha256]),
          [
            ['a.md', hash('REQ-NEW-A: first revised\n')],
            ['b.md', hash('REQ-NEW-B: second revised\n')],
            ['c.md', hash('REQ-STABLE-C: stable\n')],
          ],
        );
        assert.equal((await engine.search(search('REQ-OLD-A'))).hits.length, 0);
        assert.equal((await engine.search(search('REQ-NEW-A'))).hits.length, 1);
        assert.equal((await engine.search(search('REQ-NEW-B'))).hits.length, 1);
      } finally {
        gate.release();
        reader.read = actualRead;
        await cleanup();
      }
    },
  );
}

test('06UX-INDEX.1 active storm, rename and delete retain dirty work in bounded full reconciliation', async () => {
  const { root, paths, reader, store, engine, cleanup } = await setup({
    'a.md': 'REQ-OLD-A: first\n',
    'b.md': 'REQ-OLD-B: second\n',
    'c.md': 'REQ-OLD-C: third\n',
  });
  const actualRead = reader.read.bind(reader),
    gate = asynchronousGate();
  let held = false;
  try {
    await writeFile(join(root, 'a.md'), 'REQ-NEW-A: updated\n');
    reader.read = async (path) => {
      if (!held && path === 'a.md') {
        held = true;
        gate.enter();
        await gate.held;
      }
      return actualRead(path);
    };
    engine.changed('a.md');
    await gate.entered;
    await rename(join(root, 'b.md'), join(root, 'renamed.md'));
    paths.delete('b.md');
    paths.add('renamed.md');
    engine.changed('renamed.md');
    engine.changed('b.md');
    await rm(join(root, 'c.md'));
    paths.delete('c.md');
    engine.changed('c.md');
    for (let i = 0; i < BOUNDS.sources + 5; i++) engine.changed('synthetic-' + i + '.md');
    gate.release();
    await engine.whenIdle();
    assert.equal(engine.status().status, 'ready');
    assert.equal(engine.status().busy, false);
    assert.deepEqual(
      (await store.load()).generation!.documents.map((d) => [d.sourceId, d.sha256]),
      [
        ['a.md', hash('REQ-NEW-A: updated\n')],
        ['renamed.md', hash('REQ-OLD-B: second\n')],
      ],
    );
    assert.equal((await engine.search(search('REQ-NEW-A'))).hits.length, 1);
    assert.equal((await engine.search(search('REQ-OLD-B'))).hits[0]?.sourceId, 'renamed.md');
    assert.equal((await engine.search(search('REQ-OLD-C'))).hits.length, 0);
  } finally {
    gate.release();
    reader.read = actualRead;
    await cleanup();
  }
});

const graphMapping = {
  schemaVersion: 'oks-06b-mapping-v1',
  businessIdKey: 'id',
  rules: [
    {
      relationId: 'depends-on',
      propertyKey: 'depends',
      direction: 'author-to-target',
      targetEncoding: 'business-id',
    },
  ],
};
const graphCard = (id: string, rest = '') =>
  '---\nid: ' + id + '\n' + rest + '---\nA synthetic card.\n';
test('06B.3b local graph retrieval is distinct, scoped, ranked and reauthenticates originals', async () => {
  const { root, engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + 'REQ-RU-1 запись.\n',
    'b.md': graphCard('B') + 'English expanded body.\n',
    'foreign.md': graphCard('C') + 'REQ-RU-1 foreign.\n',
  });
  try {
    engine.configureGraph(graphMapping);
    const query = {
      requestId: 'graph-1',
      query: 'REQ-RU-1',
      limit: 2,
      matchMode: 'terms',
      scope: { mode: 'selected', kind: 'files', sourceIds: ['a.md', 'b.md'] },
      expansion: {
        depth: 1,
        direction: 'outgoing',
        fanOut: 4,
        maxExpanded: 4,
        relationIds: ['depends-on'],
      },
    };
    const result = await engine.retrieveLocalGraph(query, new AbortController().signal);
    assert.equal(result.executedMode, 'graph');
    assert.ok(!('hits' in result));
    assert.deepEqual(
      result.candidates.map((c) => [c.sourceId, c.lexicalRank, c.path.length]),
      [
        ['a.md', 1, 0],
        ['b.md', null, 1],
      ],
    );
    assert.equal(result.candidates[0]!.excerpt, 'REQ-RU-1 запись.');
    assert.equal(result.candidates[1]!.seedLexicalRank, 1);
    assert.equal(result.candidates[1]!.path[0]!.anchorEvidence[0]!.excerpt, 'depends: B');
    assert.equal(result.candidates[1]!.path[0]!.edge.status.truth, 'unverified');
    const texts = result.candidates.flatMap((c) => [
      c.excerpt,
      ...c.path.flatMap((step) => step.anchorEvidence.map((a) => a.excerpt)),
    ]);
    assert.equal(
      result.contextBytes,
      texts.reduce((n, v) => n + Buffer.byteLength(v), 0),
    );
    assert.ok(Object.isFrozen(result.candidates[1]!.path[0]!.anchorEvidence[0]!.locator));
    assert.ok(!JSON.stringify(result).includes('foreign.md'));
    await writeFile(join(root, 'foreign.md'), graphCard('B'));
    await assert.rejects(
      engine.retrieveLocalGraph(query, new AbortController().signal),
      error('GRAPH_SOURCE_STALE'),
    );
  } finally {
    await cleanup();
  }
});
const localGraphRequest = (
  query = 'REQ-LOCAL-1',
  limit = 10,
  scope: unknown = { mode: 'vault-wide' },
  expansion: Record<string, unknown> = {},
) => ({
  requestId: 'graph-local',
  query,
  limit,
  scope,
  matchMode: 'terms',
  expansion: { depth: 2, direction: 'outgoing', fanOut: 16, maxExpanded: 32, ...expansion },
});
test('06B.3b lexical ranking and duplicate seeds, explicit Top-K, depth zero and empty graph result', async () => {
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + 'REQ-LOCAL-1 first.\nREQ-LOCAL-1 second.\n',
    'b.md': graphCard('B', 'depends: C\n'),
    'c.md': graphCard('C'),
  });
  try {
    const signal = new AbortController().signal,
      q = localGraphRequest();
    await assert.rejects(engine.retrieveLocalGraph(q, signal), error('GRAPH_DISABLED'));
    engine.configureGraph(graphMapping);
    const p = await engine.retrieveLocalGraph(localGraphRequest('REQ-LOCAL-1', 2), signal);
    assert.equal(p.lexicalHitCount, 2);
    assert.equal(p.lexicalCount, 1);
    assert.equal(p.uniqueCandidateCount, 3);
    assert.equal(p.omittedByTopK, 1);
    assert.deepEqual(
      p.candidates.map((c) => [c.sourceId, c.rank, c.lexicalRank, c.seedLexicalRank]),
      [
        ['a.md', 1, 1, 1],
        ['b.md', 2, null, 1],
      ],
    );
    const zero = await engine.retrieveLocalGraph(
      localGraphRequest('REQ-LOCAL-1', 10, undefined, { depth: 0 }),
      signal,
    );
    assert.equal(zero.candidates.length, 1);
    assert.equal(zero.executedMode, 'graph');
    const empty = await engine.retrieveLocalGraph(localGraphRequest('MISSING-999'), signal);
    assert.deepEqual(empty.candidates, []);
    assert.equal(empty.uniqueCandidateCount, 0);
    const baseline = await engine.search(search('REQ-LOCAL-1'));
    assert.equal(baseline.executedMode, 'lexical');
    assert.equal(baseline.hits.length, 2);
  } finally {
    await cleanup();
  }
});
test('06B.3b property scope, incoming paths and exact multi-line authored anchors', async () => {
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'team: alpha\n') + 'REQ-LOCAL-1 selected.\n',
    'b.md': graphCard('B', 'team: alpha\ndepends:\n  - A\n'),
    'c.md': graphCard('C', 'team: beta\ndepends: A\n'),
  });
  try {
    engine.configureGraph(graphMapping);
    const scope = {
      mode: 'selected',
      kind: 'properties',
      predicates: [{ key: 'team', valueType: 'string', operator: 'eq', value: 'alpha' }],
    };
    const r = await engine.retrieveLocalGraph(
      localGraphRequest('REQ-LOCAL-1', 10, scope, { direction: 'incoming' }),
      new AbortController().signal,
    );
    assert.deepEqual(
      r.candidates.map((c) => c.sourceId),
      ['a.md', 'b.md'],
    );
    assert.ok(!JSON.stringify(r).includes('c.md'));
    const step = r.candidates[1]!.path[0]!;
    assert.equal(step.traversal, 'reverse');
    assert.deepEqual(
      step.anchorEvidence.map((a) => a.excerpt),
      ['depends:', '  - A'],
    );
    assert.deepEqual(
      step.anchorEvidence.map((a) => a.sourceId),
      ['b.md', 'b.md'],
    );
  } finally {
    await cleanup();
  }
});
test('06B.3b typed limits include repeated authored context; no partial fallback', async () => {
  const long = 'z'.repeat(17000);
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: ["B","C"]\n') + 'REQ-LOCAL-1 selected.\n',
    'b.md': '---\nid: B\n---\n' + long + '\n',
    'c.md': graphCard('C'),
  });
  try {
    engine.configureGraph(graphMapping);
    const signal = new AbortController().signal;
    await assert.rejects(
      engine.retrieveLocalGraph(
        localGraphRequest('REQ-LOCAL-1', 10, undefined, { fanOut: 1 }),
        signal,
      ),
      error('GRAPH_LIMIT'),
    );
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), signal),
      error('GRAPH_LIMIT'),
    );
    assert.equal((await engine.search(search('REQ-LOCAL-1'))).status, 'ok');
  } finally {
    await cleanup();
  }
});
test('06B.3b authored anchor text participates in the exact combined UTF-8 budget', async () => {
  const seed = 'REQ-LOCAL-1 selected.',
    body = 'z'.repeat(16360);
  assert.ok(
    Buffer.byteLength(seed + body) <= 16384 &&
      Buffer.byteLength(seed + body + 'depends: B') > 16384,
  );
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + seed + '\n',
    'b.md': '---\nid: B\n---\n' + body + '\n',
  });
  try {
    engine.configureGraph(graphMapping);
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      error('GRAPH_LIMIT'),
    );
    const zero = await engine.retrieveLocalGraph(
      localGraphRequest('REQ-LOCAL-1', 10, undefined, { depth: 0 }),
      new AbortController().signal,
    );
    assert.equal(zero.contextBytes, Buffer.byteLength(seed));
  } finally {
    await cleanup();
  }
});
test('06B.3b final catalog reauthentication catches silent identity change after lexical retrieval', async () => {
  const { engine, root, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + 'REQ-LOCAL-1 selected.\n',
    'b.md': graphCard('B'),
    'excluded.md': graphCard('C'),
  });
  const actual = engine.search.bind(engine);
  try {
    engine.configureGraph(graphMapping);
    engine.search = async (req) => {
      const r = await actual(req);
      await writeFile(join(root, 'excluded.md'), graphCard('B'));
      return r;
    };
    const scope = { mode: 'selected', kind: 'files', sourceIds: ['a.md', 'b.md'] };
    await assert.rejects(
      engine.retrieveLocalGraph(
        localGraphRequest('REQ-LOCAL-1', 10, scope),
        new AbortController().signal,
      ),
      error('GRAPH_SOURCE_STALE'),
    );
    engine.search = actual;
    await engine.whenIdle();
    const updated = await engine.retrieveLocalGraph(
      localGraphRequest('REQ-LOCAL-1', 10, scope),
      new AbortController().signal,
    );
    assert.equal(updated.candidates.length, 1);
    assert.equal(updated.projectionCoverage, 'not-disclosed');
  } finally {
    engine.search = actual;
    await cleanup();
  }
});
test('06B.3b expanded metadata-only source fails explicitly rather than inventing an excerpt', async () => {
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + 'REQ-LOCAL-1 selected.\n',
    'b.md': '---\nid: B\n---\n',
  });
  try {
    engine.configureGraph(graphMapping);
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      error('GRAPH_EVIDENCE_MISSING'),
    );
  } finally {
    await cleanup();
  }
});
test('06B.3b abort rejects promptly while physical source read retains shared slot until drain', async () => {
  const { engine, reader, cleanup } = await setup({
    'a.md': graphCard('A') + 'REQ-LOCAL-1 selected.\n',
  });
  const actual = reader.read.bind(reader),
    gate = asynchronousGate(),
    abort = new AbortController();
  try {
    engine.configureGraph(graphMapping);
    reader.read = async (path) => {
      gate.enter();
      await gate.held;
      return actual(path);
    };
    const pending = engine.retrieveLocalGraph(localGraphRequest(), abort.signal);
    const rejected = assert.rejects(pending, error('GRAPH_CANCELLED'));
    await gate.entered;
    abort.abort();
    await rejected;
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      error('GRAPH_BUSY'),
    );
    await assert.rejects(
      engine.previewPolicyMetadata('a.md', () => true),
      error('PARSER_BUSY'),
    );
    gate.release();
    reader.read = actual;
    await engine.whenIdle();
    assert.equal(
      (await engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal))
        .candidates.length,
      1,
    );
    abort.abort();
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), abort.signal),
      error('GRAPH_CANCELLED'),
    );
  } finally {
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});
test('06B.3b bounded deadline rejects while blocked, late result drains and cannot revive the lease', async (t) => {
  const { engine, reader, cleanup } = await setup({
    'a.md': graphCard('A') + 'REQ-LOCAL-1 selected.\n',
  });
  const actual = reader.read.bind(reader),
    gate = asynchronousGate();
  try {
    engine.configureGraph(graphMapping);
    reader.read = async (path) => {
      gate.enter();
      await gate.held;
      return actual(path);
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const p = engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal);
    const rejected = assert.rejects(p, error('GRAPH_TIMEOUT'));
    await gate.entered;
    t.mock.timers.tick(30001);
    await rejected;
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      error('GRAPH_BUSY'),
    );
    t.mock.timers.reset();
    gate.release();
    reader.read = actual;
    await engine.whenIdle();
    assert.equal(
      (await engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal))
        .candidates.length,
      1,
    );
  } finally {
    t.mock.timers.reset();
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});
test('06B.3b mapping revocation during physical read vetoes any late publication', async () => {
  const { engine, reader, cleanup } = await setup({
    'a.md': graphCard('A') + 'REQ-LOCAL-1 selected.\n',
  });
  const actual = reader.read.bind(reader),
    gate = asynchronousGate();
  try {
    engine.configureGraph(graphMapping);
    reader.read = async (path) => {
      gate.enter();
      await gate.held;
      return actual(path);
    };
    const p = engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      rejected = assert.rejects(p, error('GRAPH_SOURCE_STALE'));
    await gate.entered;
    engine.configureGraph(null);
    gate.release();
    await rejected;
    reader.read = actual;
    await engine.whenIdle();
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      error('GRAPH_DISABLED'),
    );
  } finally {
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});
test('06B.3c1 retained lease reauthenticates the complete catalog, without repeating lexical ranking', async () => {
  const { engine, root, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + 'REQ-LOCAL-1 selected.\n',
    'b.md': graphCard('B'),
    'excluded.md': graphCard('C'),
  });
  const actual = engine.search.bind(engine);
  let searches = 0;
  try {
    engine.configureGraph(graphMapping);
    engine.search = async (req) => {
      searches++;
      return actual(req);
    };
    const scope = { mode: 'selected', kind: 'files', sourceIds: ['a.md', 'b.md'] };
    const lease = engine.captureLocalGraph(
      localGraphRequest('REQ-LOCAL-1', 10, scope),
      new AbortController().signal,
    );
    assert.equal((await lease.read()).candidates.length, 2);
    assert.equal(searches, 1);
    await lease.verify();
    assert.equal(searches, 1);
    assert.ok(lease.current());
    await writeFile(join(root, 'excluded.md'), graphCard('B'));
    await assert.rejects(lease.verify(), error('GRAPH_SOURCE_STALE'));
    assert.equal(lease.current(), false);
    await assert.rejects(lease.verify(), error('GRAPH_SOURCE_STALE'));
  } finally {
    engine.search = actual;
    await cleanup();
  }
});
test('06B.3c1 mapping change retires retained graph lease even if mapping is restored', async () => {
  const { engine, cleanup } = await setup({ 'a.md': graphCard('A') + 'REQ-LOCAL-1 selected.\n' });
  try {
    engine.configureGraph(graphMapping);
    const lease = engine.captureLocalGraph(localGraphRequest(), new AbortController().signal);
    await lease.read();
    await lease.verify();
    engine.configureGraph(null);
    engine.configureGraph(graphMapping);
    assert.equal(lease.current(), false);
    await assert.rejects(lease.verify(), error('GRAPH_SOURCE_STALE'));
  } finally {
    await cleanup();
  }
});
test('06B.2b disabled default, explicit mapping and scoped graph exclude foreign identities and edges', async () => {
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
    'c.md': graphCard('C', 'depends: A\n'),
  });
  try {
    const signal = new AbortController().signal,
      all = { mode: 'vault-wide' };
    assert.throws(() => engine.captureGraphScope(all, signal), error('GRAPH_DISABLED'));
    engine.configureGraph(graphMapping);
    const full = engine.captureGraphScope(all, signal);
    const graph = await full.read();
    assert.equal(graph.nodes.length, 3);
    assert.equal(graph.edges.length, 2);
    assert.notEqual(graph.coverage, 'not-disclosed');
    const lease = engine.captureGraphScope(
      { mode: 'selected', kind: 'files', sourceIds: ['a.md', 'b.md'] },
      signal,
    );
    const scoped = await lease.read();
    assert.deepEqual(
      scoped.nodes.map((n) => n.sourceId),
      ['a.md', 'b.md'],
    );
    assert.equal(scoped.edges.length, 1);
    assert.equal(scoped.coverage, 'not-disclosed');
    assert.ok(!JSON.stringify(scoped).includes('c.md'));
    assert.equal((await lease.read()).scopedProjectionId, scoped.scopedProjectionId);
    assert.ok(Object.isFrozen(scoped.edges));
    assert.throws(
      () => engine.configureGraph({ ...graphMapping, unexpected: true }),
      error('GRAPH_MAPPING_INVALID'),
    );
    assert.equal(full.current(), false);
    assert.equal(lease.current(), false);
    assert.throws(
      () => engine.captureGraphScope({ mode: 'vault-wide' }, new AbortController().signal),
      error('GRAPH_DISABLED'),
    );
    assert.equal((await engine.search(search('synthetic'))).status, 'ok');
  } finally {
    await cleanup();
  }
});

test('06B.2b full catalog authentication rejects missed event on excluded identity competitor', async () => {
  const { root, engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
    'other.md': graphCard('C'),
  });
  try {
    engine.configureGraph(graphMapping);
    const selector = { mode: 'selected', kind: 'files', sourceIds: ['a.md', 'b.md'] };
    const signal = new AbortController().signal;
    const lease = engine.captureGraphScope(selector, signal);
    assert.equal((await lease.read()).edges.length, 1);
    await writeFile(join(root, 'other.md'), graphCard('B'));
    await assert.rejects(lease.read(), error('GRAPH_SOURCE_STALE'));
    assert.equal(lease.current(), false);
    await engine.whenIdle();
    const updated = await engine.captureGraphScope(selector, signal).read();
    assert.equal(updated.edges.length, 0);
    assert.equal(updated.coverage, 'not-disclosed');
  } finally {
    await cleanup();
  }
});

test('06B.2b one physical slot, source mutation and config revision retire active lease before publication', async () => {
  const { root, reader, engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
  });
  const actual = reader.read.bind(reader),
    gate = asynchronousGate();
  try {
    engine.configureGraph(graphMapping);
    const signal = new AbortController().signal,
      scope = { mode: 'vault-wide' };
    const lease = engine.captureGraphScope(scope, signal);
    reader.read = async (path) => {
      gate.enter();
      await gate.held;
      return actual(path);
    };
    const work = lease.read();
    await gate.entered;
    await assert.rejects(engine.captureGraphScope(scope, signal).read(), error('GRAPH_BUSY'));
    await assert.rejects(
      engine.previewPolicyMetadata('a.md', () => true),
      error('PARSER_BUSY'),
    );
    engine.configureGraph(null);
    assert.equal(lease.current(), false);
    await writeFile(join(root, 'a.md'), graphCard('A'));
    engine.changed('a.md');
    assert.equal(engine.status().busy, false); // queued until physical read drains
    gate.release();
    await assert.rejects(work, error('GRAPH_SOURCE_STALE'));
    reader.read = actual;
    await engine.whenIdle();
    engine.configureGraph(graphMapping);
    assert.equal((await engine.captureGraphScope(scope, signal).read()).edges.length, 0);
  } finally {
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});

test('06B.2b abort, pause, rename, restart and close retire graph leases', async () => {
  const { root, paths, reader, store, engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
  });
  const abort = new AbortController(),
    scope = { mode: 'vault-wide' };
  try {
    engine.configureGraph(graphMapping);
    const lease = engine.captureGraphScope(scope, abort.signal);
    assert.equal((await lease.read()).edges.length, 1);
    abort.abort();
    assert.equal(lease.current(), false);
    await assert.rejects(lease.read(), error('GRAPH_CANCELLED'));
    const next = engine.captureGraphScope(scope, new AbortController().signal);
    engine.cancel();
    assert.equal(next.current(), false);
    assert.throws(
      () => engine.captureGraphScope(scope, new AbortController().signal),
      error('GRAPH_UNAVAILABLE'),
    );
    await rename(join(root, 'b.md'), join(root, 'renamed.md'));
    paths.delete('b.md');
    paths.add('renamed.md');
    engine.resume();
    await engine.whenIdle();
    const after = engine.captureGraphScope(scope, new AbortController().signal);
    assert.equal((await after.read()).edges[0]?.to, 'renamed.md');
    await engine.close();
    assert.equal(after.current(), false);
    const restarted = newEngine(reader, store);
    try {
      await restarted.start();
      await restarted.whenIdle();
      assert.throws(
        () => restarted.captureGraphScope(scope, new AbortController().signal),
        error('GRAPH_DISABLED'),
      );
      restarted.configureGraph(graphMapping);
      assert.equal(
        (await restarted.captureGraphScope(scope, new AbortController().signal).read()).edges[0]
          ?.to,
        'renamed.md',
      );
    } finally {
      await restarted.close();
    }
  } finally {
    await cleanup();
  }
});

test('06B.2b canonical worker reparse rejects self-consistent but forged index metadata', async () => {
  const { engine, reader, store, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
  });
  try {
    await engine.close();
    const loaded = await store.load();
    assert.ok(loaded.generation);
    const docs = structuredClone(loaded.generation.documents);
    docs[0]!.properties.find((p) => p.key === 'depends')!.value = 'A';
    const forged = makeGeneration(reader.rootId, docs);
    await store.commit(forged);
    const restarted = newEngine(reader, store);
    try {
      await restarted.start();
      await restarted.whenIdle();
      restarted.configureGraph(graphMapping);
      const lease = restarted.captureGraphScope(
        { mode: 'vault-wide' },
        new AbortController().signal,
      );
      await assert.rejects(lease.read(), error('GRAPH_INDEX_UNAUTHENTICATED'));
      assert.equal(lease.current(), false);
      // An optional graph failure cannot disable ordinary lexical search.
      assert.equal((await restarted.search(search('synthetic'))).status, 'ok');
    } finally {
      await restarted.close();
    }
  } finally {
    await cleanup();
  }
});

test('06B.2b cached projection rehashes entire catalog without repeated worker reparse', async () => {
  const { engine, reader, store, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
  });
  const parser = new WorkerMarkdownParser(
    join(process.cwd(), '.test-build', 'standalone-worker.js'),
    syntheticNodeWorkerPort,
  );
  let parses = 0,
    reads = 0;
  const originalParse = parser.parse.bind(parser),
    originalRead = reader.read.bind(reader);
  parser.parse = async (...args) => {
    parses++;
    return originalParse(...args);
  };
  reader.read = async (path) => {
    reads++;
    return originalRead(path);
  };
  try {
    await engine.close();
    const restarted = new StandaloneEngine(reader, store, parser);
    try {
      await restarted.start();
      await restarted.whenIdle();
      restarted.configureGraph(graphMapping);
      const lease = restarted.captureGraphScope(
        { mode: 'vault-wide' },
        new AbortController().signal,
      );
      const p0 = parses,
        r0 = reads,
        first = await lease.read();
      assert.equal(parses - p0, 2);
      assert.equal(reads - r0, 4);
      const p1 = parses,
        r1 = reads,
        second = await lease.read();
      assert.equal(parses, p1);
      assert.equal(reads - r1, 2);
      assert.equal(first.scopedProjectionId, second.scopedProjectionId);
      restarted.configureGraph({ ...graphMapping, rules: [] });
      assert.equal(lease.current(), false);
      const third = await restarted
        .captureGraphScope({ mode: 'vault-wide' }, new AbortController().signal)
        .read();
      assert.equal(third.edges.length, 0);
      assert.notEqual(third.mappingId, first.mappingId);
    } finally {
      await restarted.close();
    }
  } finally {
    reader.read = originalRead;
    await parser.close();
    await cleanup();
  }
});

test('06B.4 complete graph audit refreshes an aged lexical generation without skipping source proof', async () => {
  const { engine, reader, store, root, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n') + 'REQ-LOCAL-1 selected.\n',
    'b.md': graphCard('B'),
  });
  let clock = 1000,
    reads = 0;
  const actual = reader.read.bind(reader);
  try {
    await engine.close();
    const fresh = newEngine(reader, store, undefined, () => clock);
    try {
      await fresh.start();
      await fresh.whenIdle();
      fresh.configureGraph(graphMapping);
      reader.read = async (path) => {
        reads++;
        return actual(path);
      };
      clock += 30_001;
      const r = await fresh.retrieveLocalGraph(localGraphRequest(), new AbortController().signal);
      assert.equal(r.candidates.length, 2);
      assert.ok(reads >= 4);
      assert.equal((await fresh.search(search('REQ-LOCAL-1'))).status, 'ok');
      clock += 30_001;
      await writeFile(join(root, 'b.md'), graphCard('C'));
      await assert.rejects(
        fresh.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
        error('GRAPH_SOURCE_STALE'),
      );
      await fresh.whenIdle();
      const next = await fresh.retrieveLocalGraph(
        localGraphRequest(),
        new AbortController().signal,
      );
      assert.equal(next.candidates.length, 1);
    } finally {
      reader.read = actual;
      await fresh.close();
    }
  } finally {
    await cleanup();
  }
});
test('06B.4 unchanged source bytes with changed authoritative hints still retire graph before audit refresh', async () => {
  const { engine, reader, cleanup } = await setup({
    'a.md': graphCard('A') + 'REQ-LOCAL-1 selected.\n',
  });
  const actual = reader.versionHints.bind(reader);
  try {
    engine.configureGraph(graphMapping);
    reader.versionHints = async (p) => (await actual(p)).map((h) => h + '-changed');
    await assert.rejects(
      engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal),
      error('GRAPH_SOURCE_STALE'),
    );
    reader.versionHints = actual;
    await engine.whenIdle();
    assert.equal(
      (await engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal))
        .candidates.length,
      1,
    );
  } finally {
    reader.versionHints = actual;
    await cleanup();
  }
});
test('06B.2b close waits for physical graph read and prevents late result', async () => {
  const { engine, reader, cleanup } = await setup({ 'a.md': graphCard('A') });
  const actual = reader.read.bind(reader),
    gate = asynchronousGate();
  try {
    engine.configureGraph(graphMapping);
    const lease = engine.captureGraphScope({ mode: 'vault-wide' }, new AbortController().signal);
    reader.read = async (path) => {
      gate.enter();
      await gate.held;
      return actual(path);
    };
    const pending = lease.read();
    const rejected = assert.rejects(pending, error('GRAPH_SOURCE_STALE'));
    await gate.entered;
    let done = false;
    const close = engine.close().then(() => {
      done = true;
    });
    assert.equal(lease.current(), false);
    await new Promise<void>((r) => setImmediate(r));
    assert.equal(done, false);
    gate.release();
    await rejected;
    await close;
    assert.equal(done, true);
  } finally {
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});

test('06B.2b lexical response mutation cannot alter authenticated graph scope or anchors', async () => {
  const { engine, cleanup } = await setup({
    'a.md': graphCard('A', 'depends: B\n'),
    'b.md': graphCard('B'),
  });
  try {
    engine.configureGraph(graphMapping);
    const lease = engine.captureGraphScope({ mode: 'vault-wide' }, new AbortController().signal);
    const initial = await lease.read();
    const hit = (await engine.search(search('synthetic'))).hits[0]!;
    hit.properties.find((p) => p.key === 'id')!.value = 'FORGED';
    hit.sourceLocators[0]!.byteStart = 0;
    const next = await lease.read();
    assert.equal(next.scopedProjectionId, initial.scopedProjectionId);
    const scope = engine.captureGraphScope(
      {
        mode: 'selected',
        kind: 'properties',
        predicates: [{ key: 'id', valueType: 'string', value: 'A', operator: 'eq' }],
      },
      new AbortController().signal,
    );
    assert.deepEqual(
      (await scope.read()).nodes.map((n) => n.sourceId),
      ['a.md'],
    );
  } finally {
    await cleanup();
  }
});

// GS-01: actual reader/store/worker/controller paired failure-domain regression.
{
  const a = '---\nid: A\nversion: 1\ndepends: B\n---\nSynthetic alpha literal.\n';
  const b = '---\nid: B\nversion: 2\n---\nSynthetic beta literal.\n';
  const mapping = {
    schemaVersion: 'oks-06b-mapping-v1',
    businessIdKey: 'id',
    rules: [
      {
        relationId: 'depends-on',
        propertyKey: 'depends',
        direction: 'author-to-target',
        targetEncoding: 'business-id',
      },
    ],
  };
  const scoped = { requestId: 'gs01', query: 'Synthetic', limit: 10, matchMode: 'literal' };
  const all = { mode: 'vault-wide' };
  const selected = { mode: 'selected', kind: 'files', sourceIds: ['a.md'] };
  const graph = (scope = all) => ({
    ...scoped,
    scope,
    expansion: { depth: 0, direction: 'outgoing', fanOut: 4, maxExpanded: 4 },
  });
  const literal = uiRequest('alpha literal', 10);
  const typed = uiRequest('Synthetic', 10, [
    { key: 'version', valueType: 'number', value: 1, operator: 'eq' },
  ]);
  const wrong = uiRequest('Synthetic', 10, [
    { key: 'version', valueType: 'string', value: '1', operator: 'eq' },
  ]);
  function deferred() {
    let release!: () => void;
    const promise = new Promise<void>((r) => (release = r));
    return { promise, release };
  }
  async function until(f: () => boolean) {
    for (let i = 0; i < 200; i++) {
      if (f()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail('settlement did not arrive');
  }
  async function gsFixture(
    hook?: () => void,
    navigate?: ConstructorParameters<typeof SearchController>[0],
    withGeneration = false,
  ) {
    const base = await setup({ 'a.md': a, 'b.md': b });
    const { root, reader, store, engine } = base;
    engine.configureGraph(mapping);
    const cfg = {
      state: 'configured',
      transport: 'local',
      origin: 'http://127.0.0.1:1',
      identity: { model: 'synthetic', revision: 'v1' },
      limits: {
        timeoutMs: 1000,
        maxInputBytes: 4096,
        maxCandidates: 3,
        maxOutputTokens: 32,
        maxConcurrent: 1,
      },
    } as const;
    const port = withGeneration
      ? { config: () => cfg, scopeId: () => reader.rootId, verify: async () => {} }
      : undefined;
    let c!: SearchController;
    const files = new Map([
      ['a.md', { text: a }],
      ['b.md', { text: b }],
    ]);
    let selections = 0;
    const nav = new SourceNavigator(
      reader,
      {
        exact: (path) => files.get(path) ?? null,
        open: async (file) => ({
          text: () => file.text,
          select: () => {
            selections++;
          },
        }),
      },
      () => c.sharedAuthorityTransition(),
      () => c.basicNavigationTransition(),
    );
    c = new SearchController(
      navigate ?? ((hit, authority) => (authority ? nav.open(hit, authority) : nav.openBasic(hit))),
      undefined,
      undefined,
      undefined,
      port,
      () => {
        nav.invalidate();
        hook?.();
      },
    );
    c.attach(engine);
    const real = reader.read.bind(reader);
    const hold = (lateReject = false) => {
      const entered = deferred(),
        gate = deferred();
      let claimed = false;
      reader.read = async (p) => {
        if (claimed) return real(p);
        claimed = true;
        const bytes = await real(p);
        entered.release();
        await gate.promise;
        if (lateReject) throw new Error('synthetic late reject');
        return bytes;
      };
      return { entered: entered.promise, release: gate.release };
    };
    return {
      root,
      reader,
      store,
      engine,
      c,
      real,
      hold,
      selections: () => selections,
      cleanup: async () => {
        reader.read = real;
        c.dispose();
        await base.cleanup();
      },
    };
  }
  function hits(v: SearchResponse, propertyOnly = false) {
    assert.equal(v.status, 'ok');
    assert.deepEqual(
      v.hits.map((h) => h.sourceId),
      ['a.md'],
    );
    const hit = v.hits[0]!;
    if (!propertyOnly) assert.ok(hit.originalExcerpt.includes('alpha literal'));
    assert.equal(hit.sourceSha256, hash(Buffer.from(a)));
    verifySpan(hit, Buffer.from(a));
  }
  async function direct(e: StandaloneEngine) {
    hits(await e.search(literal));
    hits(await e.search(typed));
    assert.equal((await e.search(wrong)).hits.length, 0);
  }
  async function basic(c: SearchController) {
    for (const req of [
      literal,
      typed,
      uiRequest('', 10, [{ key: 'version', valueType: 'number', value: 1, operator: 'eq' }]),
    ]) {
      const r = await c.search(req);
      assert.ok(r.ok, JSON.stringify(r));
      hits(r.value, req.query === '');
      assert.equal(c.snapshot().phase, 'results');
      assert.deepEqual(c.snapshot().response, r.value);
      assert.notEqual(c.status().status, 'failed');
    }
    const r = await c.search(wrong);
    assert.ok(r.ok);
    assert.equal(r.value.hits.length, 0);
  }
  for (const route of ['graph', 'scoped', 'retained'] as const)
    for (const mode of ['normal', 'before', 'after'] as const)
      for (const transition of ['cancel', 'basic'] as const)
        for (const scope of [all, selected]) {
          test(
            'GS1/2/5 ' + route + ' ' + scope.mode + ' ' + mode + ' ' + transition,
            { timeout: 15000 },
            async () => {
              const f = await gsFixture();
              let gate: any;
              const c: any = f.c;
              const e: any = f.engine;
              let pending: any, cancel: () => void;
              try {
                if (route === 'retained') {
                  const session = c.openRetainedChatSession();
                  const turn = c.startRetainedChatTurn(session, scope, scoped);
                  assert.equal((await turn.result).ok, true);
                  gate = f.hold(mode === 'after');
                  pending = c.readRetainedChatTurn(session, turn.owner);
                  cancel = () => c.cancelRetainedChatTurn(session, turn.owner);
                } else {
                  gate = f.hold(mode === 'after');
                  if (route === 'graph') {
                    const p = {};
                    pending = c.graphSearch(graph(scope), p);
                    cancel = () => c.retireGraphPresentation(p);
                  } else {
                    const t = c.startScopedChatRetrieval(scope, scoped);
                    pending = t.result;
                    cancel = t.cancel;
                  }
                }
                await gate.entered;
                const op = route === 'graph' ? c.graphOperation : c.scopedRetrieval;
                assert.ok(op?.inFlight);
                const owner = op.abort;
                const abort = owner.abort.bind(owner);
                let attempts = 0;
                let fail = mode !== 'normal';
                owner.abort = () => {
                  attempts++;
                  if (fail && mode === 'before') throw Error('before signal');
                  abort();
                  if (fail && mode === 'after') throw Error('after signal');
                };
                if (transition === 'cancel') cancel!();
                else {
                  const r = await c.search(literal);
                  assert.ok(r.ok, JSON.stringify(r));
                  hits(r.value);
                }
                assert.equal((await pending).ok, false);
                assert.equal(attempts, 1);
                assert.equal(owner.signal.aborted, mode !== 'before');
                assert.equal(c.graphSnapshot(), null);
                if (route === 'graph') {
                  assert.ok(e.localRead);
                  await assert.rejects(
                    e.retrieveLocalGraph(graph(), new AbortController().signal),
                    /GRAPH_BUSY/,
                  );
                  await assert.rejects(
                    e.previewPolicyMetadata('a.md', () => true),
                    /PARSER_BUSY/,
                  );
                } else {
                  assert.equal(c.scopedRetrieval, op);
                  const blocked = await c.startScopedChatRetrieval(scope, scoped).result;
                  assert.equal(blocked.ok, false);
                  if (mode === 'normal') assert.equal(blocked.error, 'BUSY');
                }
                await direct(e);
                await basic(c);
                const pin = c.retirement.obligations.find((p: any) => p.owner === owner);
                if (mode !== 'normal') {
                  assert.ok(pin?.failed);
                  assert.equal(c.sharedAuthorityTransition(), true);
                  assert.equal(c.basicNavigationTransition(), false);
                  assert.throws(() => c.assertSourceRetirementSettled(), /INTERNAL_FAILURE/);
                  assert.equal((await c.graphSearch(graph(scope), {})).ok, false);
                  assert.equal((await c.startScopedChatRetrieval(scope, scoped).result).ok, false);
                }
                const current = await c.search(literal);
                assert.ok(current.ok);
                hits(current.value);
                assert.equal((await c.open(0, current.value.hits[0])).ok, true);
                assert.equal(f.selections(), 1);
                assert.equal(attempts, 1);
                gate.release();
                await e.whenIdle();
                await until(() => (route === 'graph' ? !e.localRead : !c.scopedRetrieval));
                assert.equal(c.graphSnapshot(), null);
                if (mode !== 'normal') {
                  assert.ok(c.retirement.obligations.includes(pin));
                  const current = await c.search(literal);
                  assert.ok(current.ok);
                  hits(current.value);
                  assert.equal((await c.open(0, current.value.hits[0])).ok, true);
                  assert.equal(f.selections(), 2);
                  assert.equal((await c.graphSearch(graph(scope), {})).ok, false);
                  assert.equal((await c.startScopedChatRetrieval(scope, scoped).result).ok, false);
                  assert.equal(attempts, 1);
                  fail = false;
                  const recovered = c.control('rebuild');
                  assert.equal(recovered.ok, true, JSON.stringify(recovered));
                  assert.equal(attempts, 2);
                  assert.ok(!c.retirement.obligations.some((p: any) => p.owner === owner));
                  await e.whenIdle();
                }
                await basic(c);
                if (route === 'graph')
                  assert.equal((await c.graphSearch(graph(scope), {})).ok, true);
                else
                  assert.equal((await c.startScopedChatRetrieval(scope, scoped).result).ok, true);
              } finally {
                gate?.release();
                await f.cleanup();
              }
            },
          );
        }
  test('GS2 close awaits exact graph physical settlement', { timeout: 15000 }, async () => {
    const f = await gsFixture();
    const g = f.hold();
    try {
      const abort = new AbortController();
      const p = f.engine.retrieveLocalGraph(graph(), abort.signal);
      const rejected = assert.rejects(p);
      await g.entered;
      abort.abort();
      await rejected;
      let closed = false;
      const closing = f.engine.close().then(() => {
        closed = true;
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(closed, false);
      g.release();
      await closing;
      assert.equal(closed, true);
    } finally {
      g.release();
      await f.cleanup();
    }
  });
  test(
    'GS3 missed source event suppresses changed original, sibling remains and reconciliation recovers',
    { timeout: 15000 },
    async () => {
      const f = await gsFixture();
      const g = f.hold();
      try {
        const p = f.c.graphSearch(graph(), {});
        await g.entered;
        await writeFile(join(f.root, 'a.md'), a.replace('alpha literal', 'changed literal'));
        const r = await f.engine.search(uiRequest('Synthetic', 10));
        assert.ok(!r.hits.some((h) => h.sourceId === 'a.md'));
        assert.ok(r.hits.some((h) => h.sourceId === 'b.md'));
        g.release();
        assert.equal((await p).ok, false);
        await f.engine.whenIdle();
        const recovered = await f.engine.search(uiRequest('changed literal', 10));
        assert.equal(recovered.hits[0]?.sourceId, 'a.md');
        assert.equal((await f.engine.search(literal)).hits.length, 0);
      } finally {
        g.release();
        await f.cleanup();
      }
    },
  );
  for (const boundary of ['read', 'open'])
    test(
      'GS4 navigation ' + boundary + ' superseded by Basic; current navigation succeeds',
      { timeout: 15000 },
      async () => {
        let nav: any;
        const f = await gsFixture(
          () => nav?.invalidate(),
          (h: any, authority: any) => nav.open(h, authority),
        );
        let g: any;
        const opened = deferred(),
          release = deferred();
        let held = boundary === 'open',
          selects = 0;
        const file = {};
        try {
          nav = new SourceNavigator(f.reader, {
            exact: () => file,
            open: async () => {
              if (held) {
                held = false;
                opened.release();
                await release.promise;
              }
              return {
                text: () => a,
                select: () => {
                  selects++;
                },
              };
            },
          });
          const r = await f.c.search(literal);
          assert.ok(r.ok);
          if (!r.ok) return;
          const hit = r.value.hits[0];
          if (boundary === 'read') g = f.hold();
          const p = nav.open(hit);
          const rejected = assert.rejects(p, /NAVIGATION_REJECTED/);
          await (g?.entered ?? opened.promise);
          await basic(f.c);
          g?.release();
          release.release();
          await rejected;
          assert.equal(selects, 0);
          await nav.open(hit);
          assert.equal(selects, 1);
        } finally {
          g?.release();
          release.release();
          await f.cleanup();
        }
      },
    );
  test(
    'GS4 shared hook failure denies Basic, exact hook recovery restores Basic',
    { timeout: 15000 },
    async () => {
      let fail = false;
      let calls = 0;
      const f = await gsFixture(() => {
        calls++;
        if (fail) throw Error('synthetic hook failure');
      });
      try {
        await basic(f.c);
        fail = true;
        const r = await f.c.search(literal);
        assert.equal(r.ok, false);
        assert.equal((f.c as any).retirement.sharedHookFault, true);
        fail = false;
        await basic(f.c);
        assert.equal((f.c as any).retirement.sharedHookFault, false);
        assert.ok(calls > 1);
      } finally {
        await f.cleanup();
      }
    },
  );
  async function prepared(c: any, session: any) {
    const turn = c.startRetainedChatTurn(session, selected, scoped);
    const r = await turn.result;
    assert.equal(r.ok, true);
    const stamp = await c.bindRetainedGenerationCredential(session, turn.owner, 'synthetic');
    let draft = c.createRetainedChatClassificationDraft(session, turn.owner, stamp);
    for (const item of [draft.question, ...draft.evidence])
      draft = c.attestRetainedChatClassification(session, turn.owner, draft, item.id, 'synthetic');
    const preview = await c.prepareRetainedChatGeneration(session, turn.owner, draft);
    return { turn, preview, hit: r.value.hits[0] };
  }
  test(
    'GS2/5 physicalReads survives generation logical settlement; Basic independent, no second scoped admission',
    { timeout: 15000 },
    async () => {
      const f = await gsFixture(undefined, undefined, true);
      let g: any;
      const c: any = f.c;
      let verifyDone: Promise<any> | undefined;
      try {
        const session = c.openRetainedChatSession();
        const x = await prepared(c, session);
        g = f.hold();
        let generatorCalls = 0;
        c.generator = {
          run: async (_input: any, _token: any, ctx: any, verify: any) => {
            generatorCalls++;
            verifyDone = verify(x.hit).catch(() => {});
            await new Promise<void>((r) =>
              ctx.signal.addEventListener('abort', () => r(), { once: true }),
            );
            throw Error('synthetic terminal generator');
          },
        };
        const gen = c.confirmRetainedChatGeneration(session, x.turn.owner, x.preview);
        await g.entered;
        const op = c.scopedRetrieval;
        assert.equal(op.physicalReads, 1);
        c.cancelRetainedChatTurn(session, x.turn.owner);
        assert.equal((await gen).ok, false);
        assert.equal(op.inFlight, false);
        assert.equal(op.physicalReads, 1);
        assert.equal(c.scopedRetrieval, op);
        await basic(c);
        assert.equal((await c.startScopedChatRetrieval(selected, scoped).result).error, 'BUSY');
        assert.equal(generatorCalls, 1);
        g.release();
        await verifyDone;
        await until(() => !c.scopedRetrieval);
        assert.equal(op.physicalReads, 0);
        assert.equal((await c.startScopedChatRetrieval(selected, scoped).result).ok, true);
        assert.equal(c.readRetainedChatHistory(session).length, 0);
      } finally {
        g?.release();
        await f.cleanup();
      }
    },
  );
  test(
    'GS4 retained history citation actual engine + navigator: stale navigation cannot select; new current citation works',
    { timeout: 15000 },
    async () => {
      let nav: any;
      const f = await gsFixture(
        () => nav?.invalidate(),
        (h: any, authority: any) => nav.open(h, authority),
        true,
      );
      const c: any = f.c;
      const entered = deferred(),
        release = deferred();
      let held = false,
        selects = 0;
      const file = {};
      try {
        nav = new SourceNavigator(f.reader, {
          exact: () => file,
          open: async () => {
            if (held) {
              held = false;
              entered.release();
              await release.promise;
            }
            return {
              text: () => a,
              select: () => {
                selects++;
              },
            };
          },
        });
        const session = c.openRetainedChatSession();
        async function complete() {
          const x = await prepared(c, session);
          c.generator = {
            run: async () => [
              { kind: 'quotation', text: x.hit.originalExcerpt, citations: [x.hit] },
            ],
          };
          assert.equal(
            (await c.confirmRetainedChatGeneration(session, x.turn.owner, x.preview)).ok,
            true,
          );
          return c.readRetainedChatHistory(session).at(-1).id;
        }
        const id = await complete();
        assert.equal((await c.openRetainedChatCitation(session, id, 0, 0)).ok, true);
        assert.equal(selects, 1);
        held = true;
        const pending = c.openRetainedChatCitation(session, id, 0, 0);
        await entered.promise;
        await basic(c);
        release.release();
        assert.equal((await pending).ok, false);
        assert.equal(selects, 1);
        await until(() => !c.scopedRetrieval);
        const next = await complete();
        assert.equal((await c.openRetainedChatCitation(session, next, 0, 0)).ok, true);
        assert.equal(selects, 2);
        await writeFile(join(f.root, 'a.md'), a.replace('alpha literal', 'changed literal'));
        assert.equal((await c.openRetainedChatCitation(session, next, 0, 0)).ok, false);
        assert.equal(selects, 2);
      } finally {
        release.release();
        await f.cleanup();
      }
    },
  );
  for (const route of ['graph', 'scoped'])
    for (const after of [false, true])
      for (const terminal of ['retry', 'running']) {
        test(
          'GS5 actual ' + route + ' terminal ' + terminal + ' afterSignal=' + after,
          { timeout: 15000 },
          async (t) => {
            const f = await gsFixture();
            const c: any = f.c;
            const g = f.hold();
            let attempts = 0,
              diagnostics = 0;
            t.mock.method(console, 'warn', (message: unknown) => {
              if (message === 'SEARCH_TERMINAL_RETIREMENT_FAILED') diagnostics++;
            });
            try {
              const presentation = {};
              const turn = route === 'scoped' ? c.startScopedChatRetrieval(selected, scoped) : null;
              const pending = turn?.result ?? c.graphSearch(graph(selected), presentation);
              await g.entered;
              const owner = (route === 'graph' ? c.graphOperation : c.scopedRetrieval).abort;
              const real = owner.abort.bind(owner);
              owner.abort = () => {
                attempts++;
                if (attempts === 1) {
                  if (after) real();
                  if (terminal === 'running') c.dispose();
                  throw Error('synthetic terminal cut');
                }
                real();
              };
              if (turn) turn.cancel();
              else c.retireGraphPresentation(presentation);
              assert.equal((await pending).ok, false);
              const pin = c.retirement.obligations.find((p: any) => p.owner === owner);
              assert.ok(pin?.failed);
              g.release();
              await f.engine.whenIdle();
              await until(() =>
                route === 'graph' ? !(f.engine as any).localRead : !c.scopedRetrieval,
              );
              assert.ok(c.retirement.obligations.includes(pin));
              c.dispose();
              c.dispose();
              assert.equal(attempts, terminal === 'retry' ? 2 : 1);
              assert.equal(c.retirement.obligations.includes(pin), terminal === 'running');
              assert.equal(diagnostics, terminal === 'running' ? 1 : 0);
              assert.equal((await c.search(literal)).ok, false);
              assert.equal(c.graphSnapshot(), null);
            } finally {
              g.release();
              await f.cleanup();
            }
          },
        );
      }
  for (const route of ['graph', 'scoped'])
    test(
      'GS3/5 ' +
        route +
        ' nested real source change inside abort retains shared denial until recovery',
      { timeout: 15000 },
      async () => {
        const f = await gsFixture();
        const c: any = f.c;
        const g = f.hold();
        try {
          const p = {};
          const turn = route === 'scoped' ? c.startScopedChatRetrieval(selected, scoped) : null;
          const pending = turn?.result ?? c.graphSearch(graph(selected), p);
          await g.entered;
          const owner = (route === 'graph' ? c.graphOperation : c.scopedRetrieval).abort;
          const real = owner.abort.bind(owner);
          let aborts = 0,
            failSource = true;
          const sourceRevision = c.sourceAuthorityRevision();
          let nested: any;
          owner.abort = () => {
            aborts++;
            if (!failSource) {
              real();
              return;
            }
            c.invalidateSource([
              () => {
                if (failSource) throw Error('synthetic source retirement failure');
                f.engine.changed('a.md');
              },
            ]);
            nested = c.search(literal);
            real();
            throw Error('synthetic optional retirement failure');
          };
          const r = await c.search(literal);
          assert.equal(r.ok, false);
          assert.equal((await pending).ok, false);
          assert.equal((await nested).ok, false);
          assert.equal(aborts, 1);
          assert.notEqual(c.sourceAuthorityRevision(), sourceRevision);
          assert.ok(c.retirement.obligations.some((p: any) => p.kind === 'source' && p.failed));
          assert.ok(c.retirement.obligations.some((p: any) => p.owner === owner && p.failed));
          g.release();
          await f.engine.whenIdle();
          failSource = false;
          assert.equal(c.control('rebuild').ok, true);
          await f.engine.whenIdle();
          await basic(c);
        } finally {
          g.release();
          await f.cleanup();
        }
      },
    );

  test(
    'GS3 failed Graph pin cannot make a changed original current; verified sibling survives',
    { timeout: 15000 },
    async () => {
      const f = await gsFixture(),
        g = f.hold(),
        c: any = f.c;
      let fault = true;
      try {
        const owner = {};
        const pending = c.graphSearch(graph(), owner);
        await g.entered;
        const abort = c.graphOperation.abort,
          real = abort.abort.bind(abort);
        abort.abort = () => {
          if (fault) throw Error('synthetic optional failure');
          real();
        };
        c.retireGraphPresentation(owner);
        assert.equal((await pending).ok, false);
        await writeFile(join(f.root, 'a.md'), a.replace('alpha literal', 'changed literal'));
        const r = await c.search(uiRequest('Synthetic', 10));
        assert.ok(r.ok);
        assert.ok(!r.value.hits.some((h: any) => h.sourceId === 'a.md'));
        assert.ok(r.value.hits.some((h: any) => h.sourceId === 'b.md'));
        assert.ok(c.retirement.obligations.some((p: any) => p.owner === abort && p.failed));
        g.release();
        await f.engine.whenIdle();
        fault = false;
        assert.equal(c.control('rebuild').ok, true);
        await f.engine.whenIdle();
        const recovered = await c.search(uiRequest('changed literal', 10));
        assert.ok(recovered.ok);
        assert.equal(recovered.value.hits[0]?.sourceId, 'a.md');
      } finally {
        fault = false;
        g.release();
        await f.cleanup();
      }
    },
  );
  test(
    'GS3/5 nested source overflow with failed scoped owner remains terminal-only',
    { timeout: 15000 },
    async () => {
      const f = await gsFixture(),
        g = f.hold(),
        c: any = f.c;
      let fault = true,
        attempts = 0;
      try {
        const turn = c.startScopedChatRetrieval(selected, scoped);
        await g.entered;
        const owner = c.scopedRetrieval.abort,
          real = owner.abort.bind(owner);
        owner.abort = () => {
          attempts++;
          if (fault) {
            c.invalidateSource(Array.from({ length: 4097 }, () => () => {}));
            throw Error('synthetic optional failure');
          }
          real();
        };
        turn.cancel();
        assert.equal((await turn.result).ok, false);
        assert.equal(c.retirement.overflow, true);
        assert.ok(c.retirement.obligations.some((p: any) => p.owner === owner && p.failed));
        assert.equal((await c.search(literal)).ok, false);
        assert.equal(c.basicNavigationTransition(), true);
        assert.equal(c.control('rebuild').ok, false);
        assert.equal(attempts, 1);
        g.release();
        await f.engine.whenIdle();
        assert.equal((await c.search(literal)).ok, false);
      } finally {
        fault = false;
        g.release();
        await f.cleanup();
      }
    },
  );
  test(
    'GS5 result observer may supersede Basic without clearing or retrying failed pin',
    { timeout: 15000 },
    async () => {
      const f = await gsFixture(),
        g = f.hold(),
        c: any = f.c;
      let fault = true,
        attempts = 0;
      try {
        const turn = c.startScopedChatRetrieval(selected, scoped);
        await g.entered;
        const owner = c.scopedRetrieval.abort,
          real = owner.abort.bind(owner);
        owner.abort = () => {
          attempts++;
          if (fault) throw Error('synthetic optional failure');
          real();
        };
        turn.cancel();
        assert.equal((await turn.result).ok, false);
        const pin = c.retirement.obligations.find((p: any) => p.owner === owner);
        assert.ok(pin?.failed);
        let next: ReturnType<SearchController['search']> | undefined;
        const off = f.c.subscribe(() => {
          if (!next && f.c.snapshot().phase === 'results') next = f.c.search(typed);
        });
        try {
          assert.deepEqual(await f.c.search(literal), {
            apiVersion: 1,
            ok: false,
            error: 'SUPERSEDED',
          });
          assert.ok(next);
          const result = await next;
          assert.ok(result.ok);
          hits(result.value);
          assert.deepEqual(f.c.snapshot().response, result.value);
          assert.equal(attempts, 1);
          assert.ok(c.retirement.obligations.includes(pin));
        } finally {
          off();
        }
      } finally {
        fault = false;
        g.release();
        await f.cleanup();
      }
    },
  );
}

test('canonical source selectors apply before Top-K and never widen an intersection', async () => {
  const { engine, cleanup } = await setup({
    'a.md': 'ARCH-CLI-921\n',
    'project/a.md': 'ARCH-CLI-921\n',
    'project-other/a.md': 'ARCH-CLI-921\n',
  });
  try {
    const filtered = await engine.search(
      search('ARCH-CLI-921', { limit: 1, formats: ['markdown'], folders: ['project'] }),
    );
    assert.deepEqual(
      filtered.hits.map((hit) => hit.sourceId),
      ['project/a.md'],
    );
    const excluded = await engine.search(
      search('ARCH-CLI-921', { scope: ['a.md'], folders: ['project'] }),
    );
    assert.equal(excluded.hits.length, 0);
    const unavailable = await engine.search(search('ARCH-CLI-921', { formats: ['pdf'] }));
    assert.equal(unavailable.status, 'failed');
    assert.equal(unavailable.error, 'CAPABILITY_UNAVAILABLE');
  } finally {
    await cleanup();
  }
});
