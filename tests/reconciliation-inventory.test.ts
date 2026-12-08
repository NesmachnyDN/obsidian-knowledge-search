import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ReconciliationInventory,
  auditExistingSources,
} from '../plugin/src/standalone/reconciliation-inventory';
import type { AttachmentSourceVersion } from '../plugin/src/standalone/native-document';
import { extractReconciliationTargets } from '../plugin/src/standalone/reconciliation-extraction';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { hash, StandaloneError } from '../plugin/src/standalone/contracts';

const rootId = hash('reconciliation-fixture');
const bytes = (value: string) => Buffer.from(value + '\n');

function inventoryFixture() {
  const sources = new Map(Array.from({ length: 9 }, (_, i) => [i + '.md', bytes('source ' + i)]));
  const paths = [...sources.keys()];
  const previous = [...sources].map(([path, raw]) => parseMarkdown(path, raw, rootId));
  const unavailable = new Set(['removed.txt']);
  const draft = new ReconciliationInventory(paths, previous, unavailable);
  const reads: string[] = [];
  let active = 0,
    peak = 0,
    retired = false;
  const provider = {
    rootId,
    list: async () => paths,
    versionHints: async (p: readonly string[]) => [...p],
    read: async (path: string) => {
      active++;
      peak = Math.max(peak, active);
      reads.push(path);
      try {
        await Promise.resolve();
        const raw = sources.get(path);
        if (!raw) throw new StandaloneError('SOURCE_CHANGED');
        return raw;
      } finally {
        active--;
      }
    },
  };
  const ports = {
    provider,
    requireScope: () => {},
    retired: () => retired,
    attachmentsEnabled: false,
  };
  return {
    sources,
    paths,
    draft,
    unavailable,
    reads,
    ports,
    peak: () => peak,
    retire: () => {
      retired = true;
    },
  };
}

test('full audit observes every original in bounded batches and selects only changed projections', async () => {
  const f = inventoryFixture();
  f.sources.set('4.md', bytes('changed'));
  const result = await auditExistingSources(f.paths, f.draft, f.ports);
  assert.ok(result);
  assert.deepEqual([...result.changed], ['4.md']);
  assert.equal(result.unchanged, 8);
  assert.deepEqual(f.reads, f.paths);
  assert.equal(f.peak(), 4);
  assert.deepEqual(f.draft.targets(f.paths, true, new Set(), result.changed), ['4.md']);
  assert.equal(f.unavailable.size, 0);
});

test('retirement inside the first audit batch prevents all later batches and returns no candidate', async () => {
  const f = inventoryFixture();
  const actual = f.ports.provider.read;
  f.ports.provider.read = async (path) => {
    const raw = await actual(path);
    f.retire();
    return raw;
  };
  assert.equal(await auditExistingSources(f.paths, f.draft, f.ports), null);
  assert.deepEqual(f.reads, f.paths.slice(0, 4));
});

test('unreadable Markdown remains fail closed even when optional attachments are enabled', async () => {
  const f = inventoryFixture();
  f.sources.delete('0.md');
  f.ports.attachmentsEnabled = true;
  await assert.rejects(auditExistingSources(f.paths, f.draft, f.ports), /SOURCE_CHANGED/);
  assert.deepEqual(f.reads, f.paths.slice(0, 4));
});

test('deferred admission retains unchanged originals but removes modified and deleted projections without extraction', async () => {
  const sources = new Map([
    ['same.txt', bytes('same')],
    ['changed.txt', bytes('new')],
    ['new.txt', bytes('new')],
  ]);
  const previous = ['same.txt', 'changed.txt', 'deleted.txt'].map(
    (path): AttachmentSourceVersion => ({
      sourceId: path,
      vaultRelativePath: path,
      sha256: hash(bytes(path === 'same.txt' ? 'same' : 'old')),
      sourceType: 'txt',
      scopeId: rootId,
      extractionStatus: 'empty',
      profileId: 'oks-txt-native-v1',
      properties: [],
      wikiLinks: [],
      diagnostics: [],
      blocks: [],
      pageCount: null,
      attachmentIdentity: {
        schema: 'oks-p1-attachment-cache-v1',
        profileId: 'oks-txt-native-v1',
        optionsDigest: hash('options'),
        buildId: hash('build'),
        runtimeId: hash('runtime'),
      },
    }),
  );
  const paths = [...sources.keys()];
  const unavailable = new Set<string>();
  const draft = new ReconciliationInventory(paths, previous, unavailable, null);
  const provider = {
    rootId,
    list: async () => paths,
    versionHints: async () => paths,
    read: async (path: string) => sources.get(path)!,
  };
  const requireScope = () => {};
  const retired = () => false;
  const audit = await auditExistingSources(paths, draft, {
    provider,
    requireScope,
    retired,
    attachmentsEnabled: true,
  });
  assert.deepEqual([...audit!.changed], ['changed.txt', 'new.txt']);
  let attempts = 0;
  const unexpected = async (): Promise<never> => {
    attempts++;
    throw Error('unexpected extraction');
  };
  const authority = { current: () => true, allows: () => true };
  const result = await extractReconciliationTargets(
    [...audit!.changed],
    draft,
    unavailable,
    new AbortController(),
    authority,
    authority.current,
    {
      provider,
      parser: { parse: unexpected, close: async () => {} },
      attachments: {
        parse: unexpected,
        verify: unexpected,
        projectionCompatibility: unexpected,
        close: async () => {},
      },
      segmentedStore: () => null,
      requireScope,
      retired,
      yieldJob: async () => {},
    },
  );
  assert.equal(result, true);
  assert.equal(attempts, 0);
  assert.deepEqual(draft.documents(), [previous[0]]);
  assert.deepEqual([...unavailable], ['changed.txt', 'new.txt']);
});
