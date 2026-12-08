import { test } from 'node:test';
import { asynchronousGate, atRenameOnce, search } from './helpers/standalone-fixture';
import type { AttachmentPort } from '../plugin/src/standalone/attachment-port';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { canonical, sha } from '../plugin/src/advanced/protocol';
import {
  hash,
  SCHEMA,
  PROTOCOL,
  StandaloneError,
  type Predicate,
} from '../plugin/src/standalone/contracts';
import { MARKDOWN_PROFILE } from '../plugin/src/standalone/shared';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
} from '../plugin/src/standalone/hard-search-scope';
import { terms } from '../plugin/src/standalone/markdown-parse';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import {
  NATIVE_LOCATOR_VERSION,
  type AttachmentSourceVersion,
  type NativeParsedBlock,
} from '../plugin/src/standalone/native-document';
import {
  SEGMENTED_RESOURCE_LIMITS,
  SegmentedGenerationStore,
  segmentedDiskAdmission,
  segmentedManifestAdmission,
  segmentedGenerationId,
  validateSegmentedGeneration,
  type SegmentedAttachmentSource,
} from '../plugin/src/standalone/segmented-generation';

const ROOT = hash('segmented-root');
const PROFILE = 'oks-txt-native-v1' as const;
const IDENTITY = {
  schema: 'oks-p1-attachment-cache-v1' as const,
  profileId: PROFILE,
  optionsDigest: hash('options'),
  buildId: hash('build'),
  runtimeId: hash('runtime'),
};

function block(sourceId: string, digest: string, order: number, text: string): NativeParsedBlock {
  const locator = {
    locatorVersion: NATIVE_LOCATOR_VERSION,
    locatorKind: 'native' as const,
    sourceVersion: digest,
    blockOrder: order,
    byteStart: null,
    byteEnd: null,
    charStart: null,
    charEnd: null,
    lineStart: null,
    lineEnd: null,
    nativeItemRef: `line:${order + 1}`,
    nativeRepresentation: 'text-line',
    contentLayer: 'body',
    locations: [],
    table: null,
    row: null,
    diagnostics: [],
  };
  return {
    sourceId,
    sourceSha256: digest,
    blockId: sha(canonical([digest, PROFILE, order, 'paragraph', text])),
    order,
    kind: 'paragraph',
    originalText: text,
    headings: [],
    wikiLinks: [],
    clause: null,
    textNature: 'verbatim',
    locator,
    cells: [],
    terms: terms(text),
  };
}
function document(sourceId: string, texts: string[]): AttachmentSourceVersion {
  const digest = hash(Buffer.from(texts.join('\n'), 'utf8'));
  return {
    sourceId,
    vaultRelativePath: sourceId,
    sha256: digest,
    sourceType: 'txt',
    scopeId: ROOT,
    extractionStatus: 'ok',
    profileId: PROFILE,
    properties: [],
    wikiLinks: [],
    diagnostics: [],
    pageCount: null,
    attachmentIdentity: IDENTITY,
    blocks: texts.map((text, index) => block(sourceId, digest, index, text)),
  };
}

async function fixture(action: (parent: string) => Promise<void>): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), 'oks-segmented-generation-'));
  try {
    await action(parent);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

test('P1.5 segmented resource admission is bounded at measured manifest, shard and corpus limits', () => {
  assert.equal(SEGMENTED_RESOURCE_LIMITS.manifestBytes, 256 * 1024 * 1024);
  assert.equal(SEGMENTED_RESOURCE_LIMITS.evidenceBytes, 96 * 1024 * 1024);
  assert.equal(SEGMENTED_RESOURCE_LIMITS.evidenceIndexBytes, 16 * 1024 * 1024);
  assert.equal(SEGMENTED_RESOURCE_LIMITS.postingsBytes, 16 * 1024 * 1024);
  assert.equal(SEGMENTED_RESOURCE_LIMITS.totalBytes, 8 * 1024 * 1024 * 1024);
  assert.doesNotThrow(() => segmentedManifestAdmission(SEGMENTED_RESOURCE_LIMITS.manifestBytes));
  assert.throws(
    () => segmentedManifestAdmission(SEGMENTED_RESOURCE_LIMITS.manifestBytes + 1),
    /INDEX_LIMIT/,
  );
  assert.doesNotThrow(() => segmentedDiskAdmission(SEGMENTED_RESOURCE_LIMITS.totalBytes - 1, 1));
  assert.throws(
    () => segmentedDiskAdmission(SEGMENTED_RESOURCE_LIMITS.totalBytes - 1, 2),
    /INDEX_LIMIT/,
  );
});

test('P1.5 segmented store rejects an existing corpus beyond the aggregate disk envelope', async () => {
  await fixture(async (parent) => {
    const dir = join(parent, 'segmented');
    await mkdir(dir, { mode: 0o700 });
    const oversized = join(dir, 'oversize-derived-file');
    await writeFile(oversized, Buffer.alloc(1));
    await truncate(oversized, SEGMENTED_RESOURCE_LIMITS.totalBytes + 1);
    await assert.rejects(SegmentedGenerationStore.open(parent, ROOT), /INDEX_LIMIT/);
  });
});

test('P1.5 mixed owner publishes and reuses Markdown when every configured attachment is unavailable', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const markdown = await parseMarkdown(
      'card.md',
      Buffer.from('---\nproject: synthetic\n---\nsearchable markdown remains available\n'),
      ROOT,
    );
    const committed = await store.commit([markdown]);
    assert.equal(committed.generation.documents.length, 1);
    assert.equal(committed.generation.documents[0]!.sourceType, 'markdown');
    const reopened = await SegmentedGenerationStore.open(parent, ROOT);
    const loaded = await reopened.load();
    assert.equal(loaded.error, null);
    assert.equal(loaded.generation?.generationId, committed.generation.generationId);
    assert.equal(loaded.generation?.documents[0]?.sourceId, 'card.md');
  });
});

test('P1.5 segmented mixed generation persists attachment evidence and searches term/literal candidates after restart', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const first = await store.stageAttachment(
      document('a.txt', ['alpha beta', 'literal needle here']),
    );
    const committed = await store.commit([first]);
    assert.equal(committed.generation.documents.length, 1);
    assert.equal(committed.generation.documents[0]!.sourceId, 'a.txt');
    const termHits = await store.candidates([first], {
      literal: false,
      needle: 'alpha',
      tokens: ['alpha'],
      mandatoryIds: [],
      limit: 10,
    });
    assert.deepEqual(
      termHits.map((x) => x.block.originalText),
      ['alpha beta'],
    );
    const literalHits = await store.candidates([first], {
      literal: true,
      needle: 'literal needle',
      tokens: [],
      mandatoryIds: [],
      limit: 10,
    });
    assert.deepEqual(
      literalHits.map((x) => x.block.originalText),
      ['literal needle here'],
    );
    const reopened = await SegmentedGenerationStore.open(parent, ROOT);
    const loaded = await reopened.load();
    assert.equal(loaded.generation?.generationId, committed.generation.generationId);
    const descriptor = loaded.generation!.documents[0]! as SegmentedAttachmentSource;
    assert.equal(descriptor.sourceType, 'txt');
    assert.equal((await reopened.readBlock(descriptor, 1)).originalText, 'literal needle here');
  });
});

test('segmented postings preserve the exact schema, key order, bytes and digest', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const input = document('a.txt', ['beta alpha', 'alpha']);
    const doc = await store.stageAttachment(input);
    const term =
      '{"schema":"oks-p15-source-term-postings-v1","sourceId":"a.txt","sha256":"' +
      input.sha256 +
      '","blockCount":2,"postings":[["alpha",[0,1]],["beta",[0]]]}';
    const gram =
      '{"schema":"oks-p15-source-gram-postings-v1","sourceId":"a.txt","sha256":"' +
      input.sha256 +
      '","blockCount":2,"postings":[[" al",[0]],["a a",[0]],["alp",[0,1]],["bet",[0]],["eta",[0]],["lph",[0,1]],["pha",[0,1]],["ta ",[0]]]}';
    assert.equal(await readFile(join(store.dir, doc.termFile), 'utf8'), term);
    assert.equal(await readFile(join(store.dir, doc.gramFile), 'utf8'), gram);
    assert.equal(doc.termSha256, hash(term));
    assert.equal(doc.gramSha256, hash(gram));
  });
});

test('segmented descriptor rejects invalid numeric bounds even with matching generation identity', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const doc = await store.stageAttachment(document('a.txt', ['alpha']));
    const { generation } = await store.commit([doc]);
    assert.doesNotThrow(() => validateSegmentedGeneration(generation, ROOT));
    const invalid = [
      { blockCount: -1 },
      { blockCount: 0.5 },
      { evidenceBytes: 0 },
      { evidenceIndexBytes: SEGMENTED_RESOURCE_LIMITS.evidenceIndexBytes + 1 },
      { termBytes: '1' },
      { gramBytes: SEGMENTED_RESOURCE_LIMITS.postingsBytes + 1 },
    ];
    for (const patch of invalid) {
      const changed = { ...doc, ...patch } as SegmentedAttachmentSource;
      const documents = [changed];
      assert.throws(
        () =>
          validateSegmentedGeneration(
            {
              ...generation,
              documents,
              generationId: segmentedGenerationId(ROOT, documents),
            },
            ROOT,
          ),
        /INDEX_INCOMPATIBLE/,
      );
    }
  });
});

test('P1.5 segmented publication reuses immutable shards and one-source change advances generation without rewriting prior evidence', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const a = await store.stageAttachment(document('a.txt', ['alpha']));
    const b = await store.stageAttachment(document('b.txt', ['bravo']));
    const one = await store.commit([a, b]);
    const before = new Set(
      (await readdir(store.dir)).filter(
        (x) => x.startsWith('evidence-') || x.startsWith('terms-') || x.startsWith('grams-'),
      ),
    );
    const changed = await store.stageAttachment(document('a.txt', ['alpha changed']));
    const two = await store.commit([changed, b]);
    assert.notEqual(two.generation.generationId, one.generation.generationId);
    const after = new Set(
      (await readdir(store.dir)).filter(
        (x) => x.startsWith('evidence-') || x.startsWith('terms-') || x.startsWith('grams-'),
      ),
    );
    for (const name of [b.evidenceFile, b.evidenceIndexFile, b.termFile, b.gramFile]) {
      assert.ok(after.has(name));
      assert.ok(before.has(name));
    }
    assert.equal(
      (
        await store.candidates([changed, b], {
          literal: false,
          needle: 'changed',
          tokens: ['changed'],
          mandatoryIds: [],
          limit: 10,
        })
      )[0]?.doc.sourceId,
      'a.txt',
    );
  });
});

test('P1.5 segmented lexical shard corruption fails closed before evidence is returned', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const doc = await store.stageAttachment(document('a.txt', ['alpha']));
    await store.commit([doc]);
    const path = join(store.dir, doc.termFile),
      original = await readFile(path);
    const corrupt = Buffer.from(original),
      index = Math.max(0, corrupt.length - 2);
    corrupt[index] = (corrupt[index] ?? 0) ^ 1;
    await writeFile(path, corrupt);
    await assert.rejects(
      store.candidates([doc], {
        literal: false,
        needle: 'alpha',
        tokens: ['alpha'],
        mandatoryIds: [],
        limit: 10,
      }),
      /INDEX_CORRUPT/,
    );
  });
});

test('P1.5 segmented same-size evidence corruption is rejected by authenticated record digest', async () => {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const doc = await store.stageAttachment(document('a.txt', ['alpha evidence']));
    await store.commit([doc]);
    const path = join(store.dir, doc.evidenceFile),
      original = await readFile(path);
    const corrupt = Buffer.from(original);
    const at = corrupt.indexOf(Buffer.from('alpha'));
    assert.ok(at > 0);
    corrupt[at] = 'x'.charCodeAt(0);
    assert.equal(corrupt.length, original.length);
    await writeFile(path, corrupt);
    await assert.rejects(store.readBlock(doc, 0), /INDEX_CORRUPT/);
  });
});

async function withCommittedAttachment(
  action: (
    store: SegmentedGenerationStore,
    original: SegmentedAttachmentSource,
    generationId: string,
  ) => Promise<void>,
): Promise<void> {
  await fixture(async (parent) => {
    const store = await SegmentedGenerationStore.open(parent, ROOT);
    const original = await store.stageAttachment(document('a.txt', ['alpha']));
    const committed = await store.commit([original]);
    const rename = fsPromises.rename;
    try {
      await action(store, original, committed.generation.generationId);
    } finally {
      fsPromises.rename = rename;
    }
  });
}

for (const boundary of ['before', 'after'] as const) {
  test(`P1.5 segmented ${boundary}-rename rejection preserves authenticated publication semantics`, async () => {
    await withCommittedAttachment(async (store, _original, generationId) => {
      let injected = false;
      fsPromises.rename = atRenameOnce(
        fsPromises.rename,
        join(store.dir, 'CURRENT'),
        boundary,
        () => {
          injected = true;
          throw Object.assign(new Error('synthetic rejected rename'), {
            code: boundary === 'before' ? 'EACCES' : 'EIO',
          });
        },
      );
      const b = await store.stageAttachment(document('a.txt', ['bravo']));
      if (boundary === 'before') {
        await assert.rejects(store.commit([b]), /synthetic rejected rename/);
        assert.equal(
          JSON.parse(await readFile(join(store.dir, 'CURRENT'), 'utf8')).generationId,
          generationId,
        );
        assert.equal(store.isPublicationUncertain(), false);
      } else {
        const committed = await store.commit([b]);
        assert.equal(committed.publication, 'rename-authenticated-after-error');
        assert.equal(committed.maintenanceWarning, 'INDEX_DURABILITY_UNCERTAIN');
        assert.equal(
          JSON.parse(await readFile(join(store.dir, 'PREVIOUS'), 'utf8')).generationId,
          generationId,
        );
        assert.equal(
          (await store.load()).generation?.generationId,
          committed.generation.generationId,
        );
      }
      assert.equal(injected, true);
    });
  });
}

test('P1.5 segmented corrupt CURRENT falls back through INFLIGHT_PREVIOUS', async () => {
  await withCommittedAttachment(async (store, _original, generationId) => {
    const b = await store.stageAttachment(document('a.txt', ['bravo']));
    await store.commit([b]);
    await writeFile(join(store.dir, 'CURRENT'), '{corrupt-current');
    const recovered = await (
      await SegmentedGenerationStore.open(join(store.dir, '..'), ROOT)
    ).load();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.generation?.generationId, generationId);
  });
});

test('P1.5 segmented ambiguous CURRENT rejects further writes', async () => {
  await withCommittedAttachment(async (store, original) => {
    fsPromises.rename = atRenameOnce(
      fsPromises.rename,
      join(store.dir, 'CURRENT'),
      'after',
      async (destination) => {
        await writeFile(destination, '{ambiguous');
        throw Object.assign(new Error('synthetic ambiguous EIO'), { code: 'EIO' });
      },
    );
    const b = await store.stageAttachment(document('a.txt', ['bravo']));
    await assert.rejects(store.commit([b]), /INDEX_PUBLICATION_UNCERTAIN/);
    assert.equal(store.isPublicationUncertain(), true);
    await assert.rejects(store.commit([original]), /INDEX_PUBLICATION_UNCERTAIN/);
  });
});

async function assertMigratedProperties(engine: StandaloneEngine): Promise<void> {
  const cases: [Predicate, number][] = [
    [{ key: 'status', valueType: 'string', operator: 'eq', value: 'active' }, 1],
    [{ key: 'priority', valueType: 'number', operator: 'eq', value: 16 }, 1],
    [{ key: 'priority', valueType: 'string', operator: 'eq', value: '0x10' }, 0],
    [{ key: 'enabled', valueType: 'boolean', operator: 'eq', value: false }, 1],
    [{ key: 'enabled', valueType: 'string', operator: 'eq', value: 'FALSE' }, 0],
    [{ key: 'tags', valueType: 'list', operator: 'contains', value: 16 }, 1],
    [{ key: 'tags', valueType: 'list', operator: 'contains', value: '0x10' }, 0],
  ];
  for (const [predicate, expected] of cases) {
    const result = await engine.search({
      protocolVersion: PROTOCOL,
      requestId: `profile-filter-${predicate.key}-${predicate.valueType}`,
      query: 'body marker',
      requestedMode: 'lexical',
      matchMode: 'literal',
      limit: 10,
      predicates: [predicate],
    });
    assert.deepEqual(
      result.hits.map((hit) => hit.sourceId),
      expected ? ['card.md'] : [],
    );
  }
}

test(
  'P1.5 Markdown profile migration repairs persisted Properties once and reuses attachment shards',
  { timeout: 10000 },
  async () => {
    await fixture(async (parent) => {
      const vault = join(parent, 'vault');
      await mkdir(vault, { mode: 0o700 });
      const raw = Buffer.from(
        '---\nproject: synthetic\nstatus: active\ntags:\n- alpha\n- 0x10\nenabled: FALSE\npriority: 0x10\n---\nbody marker\n',
      );
      await writeFile(join(vault, 'card.md'), raw);
      await writeFile(join(vault, 'a.txt'), 'alpha');
      const abort = new AbortController();
      const fixed = captureHardSearchScope({
        version: HARD_SEARCH_SCOPE_VERSION,
        excludedFolders: [],
        excludedFiles: [],
      });
      const reader = await BoundedVaultReader.openWithScope(
        vault,
        () => ['card.md', 'a.txt'],
        {
          ...fixed,
          current: () => !abort.signal.aborted,
          retirementSignal: abort.signal,
        },
        true,
      );
      const index = join(parent, 'index');
      const store = await GenerationStore.open(index, reader.rootId);
      const segmented = await SegmentedGenerationStore.open(store.dir, reader.rootId);
      const old: ReturnType<typeof parseMarkdown> = {
        ...parseMarkdown('card.md', raw, reader.rootId),
        profileId: SCHEMA,
        properties: [],
        diagnostics: ['invalid-front-matter'],
        extractionStatus: 'partial' as const,
      };
      const attachment = await segmented.stageAttachment({
        ...document('a.txt', ['alpha']),
        scopeId: reader.rootId,
      });
      const initial = await segmented.commit([old, attachment]);
      let parses = 0,
        extracts = 0;
      let engine: StandaloneEngine | undefined;
      const open = async (beforeParse?: () => Promise<void>, close = async () => {}) => {
        engine = new StandaloneEngine(
          reader,
          await GenerationStore.open(index, reader.rootId),
          {
            parse: async (path, bytes, id) => {
              if (beforeParse) await beforeParse();
              else parses++;
              return parseMarkdown(path, bytes, id);
            },
            close,
          },
          undefined,
          undefined,
          {
            parse: async () => {
              extracts++;
              throw Error('unexpected extraction');
            },
            projectionCompatibility: async () => () => true,
            verify: async () => {},
            close: async () => {},
          },
        );
        await engine.start();
        if (!beforeParse) await engine.whenIdle();
        return engine;
      };
      try {
        // Stop an in-flight migration before publication, then reopen the old
        // authenticated generation. No attachment extraction or shard replacement.
        let entered!: () => void, release!: () => void;
        const parsing = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const blocked = new Promise<void>((resolve) => {
          release = resolve;
        });
        const interruptedEngine = await open(
          async () => {
            entered();
            await blocked;
          },
          async () => release(),
        );
        await parsing;
        await interruptedEngine.close();
        engine = undefined;
        const interrupted = await segmented.load();
        assert.equal(interrupted.generation?.generationId, initial.generation.generationId);
        assert.deepEqual(
          interrupted.generation?.documents.find((d) => d.sourceId === 'a.txt'),
          attachment,
        );
        assert.equal(extracts, 0);
        const first = await open();
        assert.equal(first.status().status, 'ready');
        assert.notEqual(first.status().generationId, initial.generation.generationId);
        assert.equal(parses, 1);
        assert.equal(extracts, 0);
        await assertMigratedProperties(first);
        const loaded = await segmented.load();
        assert.equal(
          loaded.generation?.documents.find((d) => d.sourceId === 'card.md')?.profileId,
          MARKDOWN_PROFILE,
        );
        assert.deepEqual(
          loaded.generation?.documents.find((d) => d.sourceId === 'a.txt'),
          attachment,
        );
        const generation = first.status().generationId;
        await first.close();
        engine = undefined;
        const second = await open();
        assert.equal(second.status().generationId, generation);
        assert.equal(parses, 1);
        assert.equal(extracts, 0);
      } finally {
        await engine?.close();
        abort.abort();
      }
    });
  },
);

async function nativeTextEngine(
  parent: string,
  texts: string[],
  verify: AttachmentPort['verify'],
  withCard = false,
) {
  const vault = join(parent, 'vault');
  await mkdir(vault, { mode: 0o700 });
  await writeFile(join(vault, 'a.txt'), texts.join('\n'));
  const paths = ['a.txt'];
  if (withCard) {
    await writeFile(join(vault, 'card.md'), '[[a.txt]]\n');
    paths.push('card.md');
  }
  const abort = new AbortController();
  const fixed = captureHardSearchScope({
    version: HARD_SEARCH_SCOPE_VERSION,
    excludedFolders: [],
    excludedFiles: [],
  });
  const reader = await BoundedVaultReader.openWithScope(
    vault,
    () => paths,
    {
      ...fixed,
      current: () => !abort.signal.aborted,
      retirementSignal: abort.signal,
    },
    true,
  );
  const defaultPort: AttachmentPort = {
    parse: async (path, raw) => ({
      ...document(path, Buffer.from(raw).toString('utf8').split('\n')),
      scopeId: reader.rootId,
    }),
    projectionCompatibility: async () => () => true,
    verify,
    close: async () => {},
  };
  const open = async (overrides: Partial<AttachmentPort> = {}) =>
    new StandaloneEngine(
      reader,
      await GenerationStore.open(join(parent, 'index'), reader.rootId),
      { parse: async (path, raw, id) => parseMarkdown(path, raw, id), close: async () => {} },
      undefined,
      undefined,
      { ...defaultPort, ...overrides },
      withCard ? (_card, target) => target : undefined,
    );
  return { engine: await open(), vault, abort, open, defaultPort };
}

test('native evidence verification failure counts a source once across multiple candidates', async () => {
  await fixture(async (parent) => {
    let verifications = 0;
    const { engine, abort } = await nativeTextEngine(
      parent,
      ['needle first', 'needle second'],
      async () => {
        verifications++;
        throw new Error('synthetic verification failure');
      },
    );
    try {
      await engine.start();
      await engine.whenIdle();
      assert.equal(engine.status().status, 'ready');
      const result = await engine.search({
        protocolVersion: PROTOCOL,
        requestId: 'native-stale-count',
        query: 'needle',
        requestedMode: 'lexical',
        limit: 10,
      });
      assert.equal(verifications, 1);
      assert.equal(result.staleSourceCount, 1);
      assert.deepEqual(result.hits, []);
      assert.equal(result.status, 'degraded');
    } finally {
      await engine.close();
      abort.abort();
    }
  });
});

for (const route of ['attachment', 'related'] as const) {
  test(`native ${route} navigation rejects an exact lease retired during verification`, async () => {
    await fixture(async (parent) => {
      const gate = asynchronousGate();
      let hold = false;
      const { engine, vault, abort } = await nativeTextEngine(
        parent,
        ['needle old'],
        async () => {
          if (hold) {
            gate.enter();
            await gate.held;
          }
        },
        true,
      );
      try {
        await engine.start();
        await engine.whenIdle();
        const old = (await engine.search(search('needle'))).hits[0]!;
        assert.equal(old.originalExcerpt, 'needle old');
        assert.equal(old.linkedCards?.length, 1);
        const navigate = (hit: typeof old) =>
          route === 'attachment'
            ? engine.verifyAttachmentHit(hit)
            : engine.verifyRelatedCard(hit, hit.linkedCards![0]!);
        await navigate(old);
        hold = true;
        const pending = assert.rejects(navigate(old), /NAVIGATION_REJECTED/);
        await gate.entered;
        await writeFile(join(vault, 'a.txt'), 'needle new');
        engine.changed('a.txt');
        hold = false;
        gate.release();
        await pending;
        await engine.whenIdle();
        const next = (await engine.search(search('needle'))).hits[0]!;
        assert.equal(next.originalExcerpt, 'needle new');
        assert.notEqual(next.indexGenerationId, old.indexGenerationId);
        await assert.rejects(navigate(old), /NAVIGATION_REJECTED/);
        await navigate(next);
      } finally {
        gate.release();
        await engine.close();
        abort.abort();
      }
    });
  });
}

test('persisted native projections migrate on runtime identity change and reuse on compatible restart', async () => {
  await fixture(async (parent) => {
    const { engine, vault, abort, open, defaultPort } = await nativeTextEngine(
      parent,
      ['migration needle'],
      async () => {},
      true,
    );
    let current = engine;
    const updated = { ...IDENTITY, buildId: hash('new-build'), runtimeId: hash('new-runtime') };
    let extracts = 0;
    const next: Partial<AttachmentPort> = {
      projectionCompatibility: async () => (doc) =>
        canonical(doc.attachmentIdentity) === canonical(updated),
      parse: async (...args) => {
        extracts++;
        return { ...(await defaultPort.parse(...args)), attachmentIdentity: updated };
      },
      verify: async (doc) => {
        assert.deepEqual(doc.attachmentIdentity, updated);
      },
    };
    const restart = async (overrides: Partial<AttachmentPort>) => {
      await current.close();
      current = await open(overrides);
      await current.start();
      await current.whenIdle();
    };
    try {
      await current.start();
      await current.whenIdle();
      const old = current.status().generationId;
      await restart(next);
      assert.equal(extracts, 1);
      const migrated = current.status().generationId;
      assert.notEqual(migrated, old);
      assert.equal(current.status().status, 'ready');
      assert.equal((await current.search(search('migration needle'))).hits[0]?.sourceId, 'a.txt');
      await restart(next);
      assert.equal(extracts, 1);
      assert.equal(current.status().generationId, migrated);
      let admitted = false;
      await restart({
        ...next,
        projectionCompatibility: async (...args) => {
          if (!admitted) throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
          return next.projectionCompatibility!(...args);
        },
      });
      assert.equal(current.status().error, 'ATTACHMENT_UNAVAILABLE');
      assert.equal(current.status().attachmentCoverage?.txt.unavailable, 1);
      assert.equal(current.status().attachmentCoverage?.txt.ok, 0);
      assert.equal(current.status().generationId, migrated);
      assert.equal(extracts, 1);
      assert.equal((await current.search(search('migration needle'))).hits.length, 0);
      assert.equal((await current.search(search('a.txt'))).hits[0]?.sourceId, 'card.md');
      await writeFile(join(vault, 'card.md'), '[[a.txt]] updated card');
      current.changed('card.md');
      await current.whenIdle();
      assert.equal((await current.search(search('updated card'))).hits[0]?.sourceId, 'card.md');
      assert.equal((await current.search(search('migration needle'))).hits.length, 0);
      admitted = true;
      current.reconcile();
      await current.whenIdle();
      assert.equal(current.status().status, 'ready');
      assert.equal(extracts, 1);
      assert.equal((await current.search(search('migration needle'))).hits[0]?.sourceId, 'a.txt');
      assert.equal(await readFile(join(vault, 'a.txt'), 'utf8'), 'migration needle');
    } finally {
      await current.close();
      abort.abort();
    }
  });
});
