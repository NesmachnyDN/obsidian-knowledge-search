import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkerMarkdownParser } from '../plugin/src/standalone/worker';
import { syntheticNodeWorkerPort } from './helpers/browser-worker-port';
import { makeGeneration } from '../plugin/src/standalone/contracts';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import type { BoundedVaultReader } from '../plugin/src/standalone/source';
import { newEngine, search, setup, error, asynchronousGate } from './helpers/standalone-fixture';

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
function selectedGraphFixture(excluded = false) {
  return setup(
    excluded
      ? {
          'a.md': graphCard('A', 'depends: B\n') + 'REQ-LOCAL-1 selected.\n',
          'b.md': graphCard('B'),
          'excluded.md': graphCard('C'),
        }
      : {
          'a.md': graphCard('A') + 'REQ-LOCAL-1 selected.\n',
        },
  );
}

function installReadGate(
  reader: BoundedVaultReader,
  actual: BoundedVaultReader['read'],
  gate: ReturnType<typeof asynchronousGate>,
): void {
  reader.read = async (path) => {
    gate.enter();
    await gate.held;
    return actual(path);
  };
}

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
function retrieveDefaultGraph(engine: StandaloneEngine) {
  return engine.retrieveLocalGraph(localGraphRequest(), new AbortController().signal);
}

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
    await assert.rejects(retrieveDefaultGraph(engine), error('GRAPH_LIMIT'));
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
  const { engine, root, cleanup } = await selectedGraphFixture(true);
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
    await assert.rejects(retrieveDefaultGraph(engine), error('GRAPH_EVIDENCE_MISSING'));
  } finally {
    await cleanup();
  }
});
test('06B.3b abort rejects promptly while physical source read retains shared slot until drain', async () => {
  const { engine, reader, cleanup } = await selectedGraphFixture();
  const actual = reader.read.bind(reader),
    gate = asynchronousGate(),
    abort = new AbortController();
  try {
    engine.configureGraph(graphMapping);
    installReadGate(reader, actual, gate);
    const pending = engine.retrieveLocalGraph(localGraphRequest(), abort.signal);
    const rejected = assert.rejects(pending, error('GRAPH_CANCELLED'));
    await gate.entered;
    abort.abort();
    await rejected;
    await assert.rejects(retrieveDefaultGraph(engine), error('GRAPH_BUSY'));
    await assert.rejects(
      engine.previewPolicyMetadata('a.md', () => true),
      error('PARSER_BUSY'),
    );
    gate.release();
    reader.read = actual;
    await engine.whenIdle();
    assert.equal((await retrieveDefaultGraph(engine)).candidates.length, 1);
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
  const { engine, reader, cleanup } = await selectedGraphFixture();
  const actual = reader.read.bind(reader),
    gate = asynchronousGate();
  try {
    engine.configureGraph(graphMapping);
    installReadGate(reader, actual, gate);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const p = retrieveDefaultGraph(engine);
    const rejected = assert.rejects(p, error('GRAPH_TIMEOUT'));
    await gate.entered;
    t.mock.timers.tick(30001);
    await rejected;
    await assert.rejects(retrieveDefaultGraph(engine), error('GRAPH_BUSY'));
    t.mock.timers.reset();
    gate.release();
    reader.read = actual;
    await engine.whenIdle();
    assert.equal((await retrieveDefaultGraph(engine)).candidates.length, 1);
  } finally {
    t.mock.timers.reset();
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});
test('06B.3b mapping revocation during physical read vetoes any late publication', async () => {
  const { engine, reader, cleanup } = await selectedGraphFixture();
  const actual = reader.read.bind(reader),
    gate = asynchronousGate();
  try {
    engine.configureGraph(graphMapping);
    installReadGate(reader, actual, gate);
    const p = retrieveDefaultGraph(engine),
      rejected = assert.rejects(p, error('GRAPH_SOURCE_STALE'));
    await gate.entered;
    engine.configureGraph(null);
    gate.release();
    await rejected;
    reader.read = actual;
    await engine.whenIdle();
    await assert.rejects(retrieveDefaultGraph(engine), error('GRAPH_DISABLED'));
  } finally {
    gate.release();
    reader.read = actual;
    await cleanup();
  }
});
test('06B.3c1 retained lease reauthenticates the complete catalog, without repeating lexical ranking', async () => {
  const { engine, root, cleanup } = await selectedGraphFixture(true);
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
    installReadGate(reader, actual, gate);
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
      const r = await retrieveDefaultGraph(fresh);
      assert.equal(r.candidates.length, 2);
      assert.ok(reads >= 4);
      assert.equal((await fresh.search(search('REQ-LOCAL-1'))).status, 'ok');
      clock += 30_001;
      await writeFile(join(root, 'b.md'), graphCard('C'));
      await assert.rejects(retrieveDefaultGraph(fresh), error('GRAPH_SOURCE_STALE'));
      await fresh.whenIdle();
      const next = await retrieveDefaultGraph(fresh);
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
  const { engine, reader, cleanup } = await selectedGraphFixture();
  const actual = reader.versionHints.bind(reader);
  try {
    engine.configureGraph(graphMapping);
    reader.versionHints = async (p) => (await actual(p)).map((h) => h + '-changed');
    await assert.rejects(retrieveDefaultGraph(engine), error('GRAPH_SOURCE_STALE'));
    reader.versionHints = actual;
    await engine.whenIdle();
    assert.equal((await retrieveDefaultGraph(engine)).candidates.length, 1);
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
    installReadGate(reader, actual, gate);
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
