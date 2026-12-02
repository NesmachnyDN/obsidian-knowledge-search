/** P1.3b real document bytes, production parser/cache/search and source verification. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { BoundedVaultReader, privateIndexPath } from '../plugin/src/standalone/source';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { createVerifiedAttachmentPort } from '../plugin/src/standalone/attachment-port';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import { trustedVaultRoot, readAttachmentSource, readSource } from '../plugin/src/advanced/source';
import {
  hash,
  PROTOCOL,
  validDocumentPath,
  type SearchRequest,
} from '../plugin/src/standalone/contracts';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
} from '../plugin/src/standalone/hard-search-scope';

const judgments = [
  ['book.xlsx', 'xlsx', 'XLSX-CANON', 'sheet:3!A2'],
  ['deck.pptx', 'pptx', 'PPTX-CELL', 'slide:901/shape:6/row:1:col:1/p:1'],
  ['model.archimate', 'archimate', 'ARCH-OWNER', 'id:actor-1/property:1/@value'],
  ['exchange.archimate', 'archimate', 'EXCHANGE-OWNER', 'id:exchange-1/property:1/value:1'],
  ['table.csv', 'csv', 'CSV-CANON', 'row:2:col:2'],
  ['notes.txt', 'txt', 'TXT-CANON', 'line:3'],
] as const;
const request = (query: string): SearchRequest => ({
  protocolVersion: PROTOCOL,
  requestId: 'p13b',
  query,
  requestedMode: 'lexical',
  matchMode: 'literal',
  limit: 20,
});
const generate = (vault: string) =>
  execFileSync('python3', ['-B', 'benchmarks/multiformat/practical_format_fixtures.py', vault], {
    timeout: 10000,
  });

test('P1.3b source-only verified reader admits actual document bytes without widening legacy Advanced', async () => {
  const base = await mkdtemp(join(tmpdir(), 'oks-p13b-read-'));
  try {
    generate(base);
    const root = await trustedVaultRoot(base);
    for (const [path] of judgments) {
      assert.equal(validDocumentPath(path), true);
      const verified = await readAttachmentSource(root, path);
      assert.deepEqual(Buffer.from(verified.bytes), await readFile(join(base, path)));
      assert.equal(verified.sha256, hash(verified.bytes));
      await assert.rejects(readSource(root, path), /SOURCE_REJECTED/);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

const enabled = process.env.OKS_P1_REAL_CGROUP === '1';
test(
  'P1.3b real supervised extraction, authenticated cache, unified search and lifecycle',
  {
    skip: enabled
      ? undefined
      : 'requires explicitly configured offline runtime and real Linux cgroup',
    timeout: 120000,
  },
  async () => {
    const base = await mkdtemp(join(tmpdir(), 'oks-p13b-'));
    const vault = join(base, 'vault'),
      xdg = join(base, 'xdg');
    const previous = process.env.XDG_DATA_HOME;
    const abort = new AbortController();
    let engine: StandaloneEngine | undefined;
    const runner = new AdvancedIngestRunner();
    try {
      await mkdir(vault, { mode: 0o700 });
      await mkdir(xdg, { mode: 0o700 });
      process.env.XDG_DATA_HOME = xdg;
      generate(vault);
      await writeFile(
        join(vault, 'card.md'),
        '---\nproject: synthetic\n---\n[[book.xlsx]]\nNOTE-CANON\n',
      );
      const paths = (await readdir(vault)).filter(validDocumentPath);
      const root = await trustedVaultRoot(vault);
      const fixed = captureHardSearchScope({
        version: HARD_SEARCH_SCOPE_VERSION,
        excludedFolders: [],
        excludedFiles: [],
      });
      let calls = 0;
      const extract = runner.extract.bind(runner);
      runner.extract = (...args) => {
        calls++;
        return extract(...args);
      };
      const open = async () => {
        const reader = await BoundedVaultReader.openWithScope(
          vault,
          () => paths,
          { ...fixed, current: () => !abort.signal.aborted, retirementSignal: abort.signal },
          true,
        );
        const store = await GenerationStore.open(
          privateIndexPath(vault, reader.rootId, 'synthetic'),
          reader.rootId,
        );
        const port = createVerifiedAttachmentPort(
          root,
          'synthetic',
          {
            enabled: true,
            entry: resolve('engine/document_extraction.py'),
            interpreter: process.env.OKS_P1_PYTHON ?? '',
          },
          runner,
        );
        const e = new StandaloneEngine(
          reader,
          store,
          { parse: async (path, raw, id) => parseMarkdown(path, raw, id), close: async () => {} },
          undefined,
          undefined,
          port,
          (_card, target) => target,
        );
        engine = e;
        await e.start();
        await e.whenIdle();
        return e;
      };
      let e = await open();
      assert.equal(e.status().status, 'ready', JSON.stringify(e.status()));
      assert.equal(calls, judgments.length);
      for (const [path, format, query, item] of judgments) {
        const result = await e.search(request(query));
        const hit = result.hits.find((value) => value.sourceId === path);
        assert.ok(hit, path);
        assert.equal(hit.sourceFormat, format);
        assert.equal(hit.attachmentStatus, 'ok');
        const loc = hit.sourceLocators[0];
        assert.ok(loc && loc.locatorKind === 'native');
        assert.equal(loc.nativeItemRef, item);
        assert.equal(hit.sourceSha256, hash(await readFile(join(vault, path))));
        await e.verifyAttachmentHit(hit);
      }
      assert.equal((await e.search(request('ABSENT-P13B-999'))).hits.length, 0);
      assert.equal(
        (
          await e.search({
            ...request('XLSX-CANON'),
            predicates: [
              { key: 'project', valueType: 'string', operator: 'eq', value: 'synthetic' },
            ],
          })
        ).hits[0]?.sourceId,
        'book.xlsx',
      );
      assert.equal((await e.search(request('NOTE-CANON'))).hits[0]?.sourceId, 'card.md');
      assert.equal(calls, judgments.length);
      const generation = e.status().generationId;
      await e.close();
      engine = undefined;
      e = await open();
      assert.equal(calls, judgments.length, 'warm restart must reuse authenticated extraction');
      assert.equal(e.status().generationId, generation);
      const old = (await e.search(request('CSV-CANON'))).hits[0]!;
      await writeFile(join(vault, 'table.csv'), 'Key,Value\nchanged,CSV-UPDATED\n');
      assert.equal((await e.search(request('CSV-CANON'))).hits.length, 0);
      await assert.rejects(e.verifyAttachmentHit(old));
      e.changed('table.csv');
      await e.whenIdle();
      assert.equal((await e.search(request('CSV-UPDATED'))).hits[0]?.sourceId, 'table.csv');
      await unlink(join(vault, 'notes.txt'));
      paths.splice(paths.indexOf('notes.txt'), 1);
      e.changed('notes.txt');
      await e.whenIdle();
      assert.equal((await e.search(request('TXT-CANON'))).hits.length, 0);
    } finally {
      try {
        await engine?.close();
        await runner.stop();
      } finally {
        abort.abort();
        if (previous === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = previous;
        await rm(base, { recursive: true, force: true });
      }
    }
  },
);
