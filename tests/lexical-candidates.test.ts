import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import { GenerationStore } from '../plugin/src/standalone/storage';
import {
  BOUNDS,
  PROTOCOL,
  hash,
  validateRequest,
  type SearchRequest,
  type SourceVersion,
} from '../plugin/src/standalone/contracts';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import {
  collectLexicalCandidates,
  orderLexicalCandidates,
  prepareLexicalQuery,
  prepareLexicalSelection,
} from '../plugin/src/standalone/lexical-candidates';

function query(text: string, filters: Partial<SearchRequest> = {}): SearchRequest {
  const request: SearchRequest = {
    protocolVersion: PROTOCOL,
    requestedMode: 'lexical',
    requestId: 'candidate-check',
    query: text,
    limit: 10,
    ...filters,
  };
  validateRequest(request);
  return request;
}

function note(path: string, text: string) {
  return parseMarkdown(path, Buffer.from(text), hash('synthetic-candidate-root'));
}

function candidates(documents: readonly SourceVersion[], request: SearchRequest) {
  const result = collectLexicalCandidates({
    documents,
    metadata: request.metadata,
    range: request.range,
    query: prepareLexicalQuery(request),
    selection: prepareLexicalSelection(request),
    attachmentsEnabled: false,
    attachmentAdmitted: () => false,
  });
  assert.deepEqual(result.segmented, []);
  orderLexicalCandidates(result.candidates);
  return result.candidates;
}

test('metadata-only candidates intersect scope, folder, format and typed predicates before ranking', () => {
  const documents = [
    note('allowed/a.md', '---\npriority: 7\n---\n# Note\n#selected\n'),
    note('allowed/sub/b.md', '---\npriority: 7\n---\n#selected\n'),
    note('allowed-extra/c.md', '---\npriority: 7\n---\n#selected\n'),
    note('allowed/d.md', '---\npriority: "7"\n---\n#selected\n'),
    note('allowed/e.md', '---\npriority: 7\n---\n#unrelated\n'),
  ];
  const request = query('', {
    folders: ['allowed'],
    formats: ['markdown'],
    scope: ['allowed/a.md', 'allowed-extra/c.md', 'allowed/d.md', 'allowed/e.md'],
    predicates: [{ key: 'priority', valueType: 'number', operator: 'eq', value: 7 }],
    metadata: { tag: 'selected' },
  });
  const result = candidates(documents, request);
  assert.deepEqual(
    result.map((row) => [row.doc.sourceId, row.block.originalText, row.score]),
    [['allowed/a.md', '#selected', 1]],
  );
  assert.deepEqual(candidates(documents, { ...request, formats: ['pdf'] }), []);
  assert.deepEqual(candidates(documents, { ...request, metadata: { tag: 'absent' } }), []);
});

test('selected range admits only the exact source line and removes inherited heading terms', () => {
  const text = '# headingonly\nneedle outside\nneedle inside\n';
  const selected = note('folder/selected.md', text);
  const sameText = note('folder/other.md', text);
  const block = selected.blocks.find((row) => row.originalText === 'needle inside')!;
  const { byteStart, byteEnd, charStart, charEnd } = block.locator;
  const filters = {
    scope: [selected.sourceId],
    range: {
      sourceId: selected.sourceId,
      sourceSha256: selected.sha256,
      byteStart,
      byteEnd,
      charStart,
      charEnd,
    },
  };
  for (const matchMode of ['terms', 'literal'] as const) {
    const result = candidates([selected, sameText], query('needle', { ...filters, matchMode }));
    assert.deepEqual(
      result.map((row) => [row.doc.sourceId, row.block.originalText]),
      [[selected.sourceId, 'needle inside']],
    );
  }
  assert.deepEqual(candidates([selected], query('headingonly', filters)), []);
  assert.ok(candidates([selected], query('headingonly')).length > 0);
});

test('literal ranking caps repeated occurrences and sorts equal scores by source and block order', () => {
  const repeated = 'needle '.repeat(20).trim();
  const documents = [note('z.md', repeated), note('a.md', repeated + '\n' + repeated + '\nneedle')];
  const result = candidates(documents, query('needle', { matchMode: 'literal' }));
  assert.deepEqual(
    result.map((row) => [row.doc.sourceId, row.block.order, row.score]),
    [
      ['a.md', 0, 21],
      ['a.md', 1, 21],
      ['z.md', 0, 21],
      ['a.md', 2, 6],
    ],
  );
  const overLimit = Array.from({ length: BOUNDS.termsPerQuery + 1 }, (_, i) => 't' + i).join(' ');
  assert.throws(() => prepareLexicalQuery(query(overLimit)), /QUERY_INVALID/);
});

test('ordinary engine search ignores a range added after validated admission', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'oks-lexical-range-'));
  let engine: StandaloneEngine | undefined;
  t.after(async () => {
    try {
      await engine?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  const paths = ['a.md', 'b.md'];
  const body = '# inherited\nneedle inside\nneedle outside\n';
  for (const path of paths) await writeFile(join(root, path), body);
  const reader = await BoundedVaultReader.open(root, () => paths);
  const store = await GenerationStore.open(join(root, 'index'), reader.rootId);
  engine = new StandaloneEngine(reader, store, {
    parse: async (path, bytes, rootId) => parseMarkdown(path, bytes, rootId),
    close: async () => {},
  });
  await engine.start();
  await engine.whenIdle();
  const document = note('a.md', body);
  const locator = document.blocks.find((block) => block.originalText === 'needle inside')!.locator;
  const { byteStart, byteEnd, charStart, charEnd } = locator;
  for (const matchMode of ['terms', 'literal'] as const) {
    const expected = await engine.search(query('needle', { matchMode }));
    assert.equal(expected.status, 'ok');
    assert.equal(expected.hits.length, 4);
    for (const sourceSha256 of [hash('wrong version'), document.sha256]) {
      const request = query('needle', { matchMode });
      const pending = engine.search(request);
      // The first asynchronous source enumeration yields before candidate admission.
      request.range = { sourceId: 'a.md', sourceSha256, byteStart, byteEnd, charStart, charEnd };
      assert.deepEqual(await pending, expected);
    }
  }
});
