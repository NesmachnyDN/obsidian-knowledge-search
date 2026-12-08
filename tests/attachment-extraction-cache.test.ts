import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { hash, validDocumentPath } from '../plugin/src/standalone/contracts';
import {
  AttachmentExtractionCache,
  attachmentRoute,
  type AttachmentIdentity,
  type AttachmentExtractor,
} from '../plugin/src/standalone/attachment-extraction';
import { trustedVaultRoot, type TrustedVaultRoot } from '../plugin/src/advanced/source';
import { ATTACHMENT_CACHE_LIMITS } from '../plugin/src/standalone/attachment-cache-storage';
import { RuntimeAdmissionError } from '../plugin/src/advanced/runtime-admission';
import { IngestError } from '../plugin/src/advanced/protocol';
import type { ExtractionReply } from '../plugin/src/advanced/extraction-protocol';

const identity = (
  profileId: AttachmentIdentity['profileId'] = 'docling-native-pdf-2.151.1',
): AttachmentIdentity => ({
  schema: 'oks-p1-attachment-cache-v1',
  profileId,
  optionsDigest: hash('options'),
  buildId: hash('build'),
  runtimeId: hash('runtime'),
});
const authority = { current: () => true, allows: () => true };
function empty(
  root: TrustedVaultRoot,
  input: Parameters<AttachmentExtractor['extract']>[0],
): ExtractionReply {
  return {
    protocolVersion: 5,
    requestId: 'a'.repeat(48),
    operation: 'extract',
    status: 'empty',
    source: {
      sourceId: input.sourceId,
      vaultRelativePath: input.sourceId,
      sha256: input.sha256,
      sourceType: input.profileId.includes('pdf') ? 'pdf' : 'docx',
      scopeId: root.id,
      profileId: input.profileId,
      extractionStatus: 'empty',
      properties: [],
      wikiLinks: [],
      diagnostics: [],
      pageCount: null,
      blocks: [],
    },
    error: null,
  };
}
async function fixture<T>(
  action: (root: TrustedVaultRoot, cache: AttachmentExtractionCache, base: string) => Promise<T>,
): Promise<T> {
  const base = await mkdtemp(join(tmpdir(), 'oks-p1-cache-'));
  const vault = join(base, 'vault'),
    xdg = join(base, 'xdg');
  const previous = process.env.XDG_DATA_HOME;
  try {
    await mkdir(vault, { mode: 0o700 });
    await mkdir(xdg, { mode: 0o700 });
    process.env.XDG_DATA_HOME = xdg;
    await writeFile(join(vault, 'a.pdf'), 'synthetic first');
    const root = await trustedVaultRoot(vault);
    return await action(root, new AttachmentExtractionCache(root, 'synthetic'), base);
  } finally {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
    await rm(base, { recursive: true, force: true });
  }
}
test('P1.3b registry and canonical document path gate admit exactly supported native formats', () => {
  assert.equal(attachmentRoute('a.pdf')?.profileId, 'docling-native-pdf-2.151.1');
  assert.equal(attachmentRoute('a.docx')?.profileId, 'docling-docx-2.151.1');
  for (const [path, profile] of [
    ['a.xlsx', 'oks-xlsx-native-v1'],
    ['a.pptx', 'oks-pptx-native-v1'],
    ['a.archimate', 'oks-archimate-xml-v1'],
    ['a.csv', 'oks-csv-native-v1'],
    ['a.txt', 'oks-txt-native-v1'],
  ] as const)
    assert.equal(attachmentRoute(path)?.profileId, profile);
  for (const path of [
    'a.md',
    'a.pdf',
    'a.docx',
    'a.xlsx',
    'a.pptx',
    'a.archimate',
    'a.csv',
    'a.txt',
  ])
    assert.equal(validDocumentPath(path), true);
  for (const path of [
    'a.png',
    'a.exe',
    'a.doc',
    'a.zip',
    '../a.pdf',
    '.obsidian/a.pdf',
    'a.PDF.exe',
  ]) {
    assert.equal(attachmentRoute(path), null);
    assert.equal(validDocumentPath(path), false);
  }
});
test('P1.1b exact current source and compatible identity reuse across restart', async () => {
  await fixture(async (root, cache) => {
    let calls = 0;
    const extractor: AttachmentExtractor = {
      extract: async (input) => {
        calls++;
        return empty(root, input);
      },
    };
    assert.equal(
      (await cache.resolveCurrent('a.pdf', identity(), authority, extractor)).route,
      'extract',
    );
    const reopened = new AttachmentExtractionCache(root, 'synthetic');
    assert.equal(
      (await reopened.resolveCurrent('a.pdf', identity(), authority, extractor)).route,
      'cache',
    );
    assert.equal(calls, 1);
    await writeFile(join(root.path, 'a.pdf'), 'changed');
    assert.equal(
      (await reopened.resolveCurrent('a.pdf', identity(), authority, extractor)).route,
      'extract',
    );
    assert.equal(
      (
        await reopened.resolveCurrent(
          'a.pdf',
          { ...identity(), runtimeId: hash('changed-runtime') },
          authority,
          extractor,
        )
      ).route,
      'extract',
    );
    assert.equal(calls, 3);
  });
});
test('P1.5 corrupt or forged cache manifest fails closed without parser fallback', async () => {
  await fixture(async (root, cache) => {
    let calls = 0;
    const extractor: AttachmentExtractor = {
      extract: async (input) => {
        calls++;
        return empty(root, input);
      },
    };
    await cache.resolveCurrent('a.pdf', identity(), authority, extractor);
    const file = join(cache.dir, 'manifest');
    const bytes = await readFile(file, 'utf8');
    await writeFile(file, bytes.replace(/"mac":"[a-f0-9]{64}"/, '"mac":"' + '0'.repeat(64) + '"'));
    await assert.rejects(
      cache.resolveCurrent('a.pdf', identity(), authority, extractor),
      /INDEX_CORRUPT/,
    );
    assert.equal(calls, 1);
  });
});

test('P1.5 per-source cache persists multiple entries without leaking source names in filenames', async () => {
  await fixture(async (root, cache) => {
    await writeFile(join(root.path, 'b.pdf'), 'synthetic second');
    let calls = 0;
    const extractor: AttachmentExtractor = {
      extract: async (input) => {
        calls++;
        return empty(root, input);
      },
    };
    await cache.resolveCurrent('a.pdf', identity(), authority, extractor);
    await cache.resolveCurrent('b.pdf', identity(), authority, extractor);
    const reopened = new AttachmentExtractionCache(root, 'synthetic');
    assert.equal(
      (await reopened.resolveCurrent('a.pdf', identity(), authority, extractor)).route,
      'cache',
    );
    assert.equal(
      (await reopened.resolveCurrent('b.pdf', identity(), authority, extractor)).route,
      'cache',
    );
    assert.equal(calls, 2);
    const names = await readdir(cache.dir);
    const objects = names.filter((name) => name.startsWith('entry-'));
    assert.equal(objects.length, 2);
    assert.ok(objects.every((name) => /^entry-[a-f0-9]{64}-[a-f0-9]{64}$/.test(name)));
    assert.ok(names.every((name) => !name.includes('a.pdf') && !name.includes('b.pdf')));
    assert.equal(ATTACHMENT_CACHE_LIMITS.maxEntries, 8192);
    assert.equal(ATTACHMENT_CACHE_LIMITS.maxTotalBytes, 4 * 1024 * 1024 * 1024);
    assert.ok(ATTACHMENT_CACHE_LIMITS.maxEntryBytes > 64 * 1024 * 1024);
  });
});
test('P1.5 legacy monolithic snapshot is explicitly incompatible derived state', async () => {
  await fixture(async (root, cache) => {
    const extractor: AttachmentExtractor = { extract: async (input) => empty(root, input) };
    await cache.resolveCurrent('a.pdf', identity(), authority, extractor);
    await writeFile(join(cache.dir, 'snapshot'), 'legacy', { mode: 0o600 });
    const reopened = new AttachmentExtractionCache(root, 'synthetic');
    await assert.rejects(
      reopened.resolveCurrent('a.pdf', identity(), authority, extractor),
      /INDEX_INCOMPATIBLE/,
    );
  });
});

test('P1.1b revoked authority and mutation cannot persist or activate a result', async () => {
  await fixture(async (root, cache) => {
    let calls = 0;
    const changing: AttachmentExtractor = {
      extract: async (input) => {
        calls++;
        await writeFile(join(root.path, 'a.pdf'), 'replacement');
        return empty(root, input);
      },
    };
    await assert.rejects(
      cache.resolveCurrent('a.pdf', identity(), authority, changing),
      /SOURCE_CHANGED/,
    );
    await assert.rejects(readFile(join(cache.dir, 'manifest')), { code: 'ENOENT' });
    const denied = { current: () => true, allows: () => false };
    await assert.rejects(
      cache.resolveCurrent('a.pdf', identity(), denied, changing),
      /SOURCE_CHANGED/,
    );
    assert.equal(calls, 1);
    let live = true;
    const revoked: AttachmentExtractor = {
      extract: async (input) => {
        live = false;
        return empty(root, input);
      },
    };
    await assert.rejects(
      cache.resolveCurrent(
        'a.pdf',
        identity(),
        { current: () => live, allows: () => true },
        revoked,
      ),
      /SOURCE_CHANGED/,
    );
    await assert.rejects(readFile(join(cache.dir, 'manifest')), { code: 'ENOENT' });
  });
});
test('P1.5 kernel cache lock fences an independent writer and releases on process death', async () => {
  await fixture(async (root, cache) => {
    let calls = 0;
    const extractor: AttachmentExtractor = {
      extract: async (input) => {
        calls++;
        return empty(root, input);
      },
    };
    await cache.resolveCurrent('a.pdf', identity(), authority, extractor);
    const lock = join(cache.dir, 'write-lock');
    let child: ChildProcess | undefined;
    try {
      child = spawn(
        process.execPath,
        [
          '-e',
          `
        const fs=require('node:fs'),cp=require('node:child_process');
        const fd=fs.openSync(process.argv[1],'r+');
        const r=cp.spawnSync('/usr/bin/flock',['--exclusive','--nonblock','3'],{stdio:['ignore','ignore','ignore',fd]});
        if(r.status!==0)process.exit(2);process.stdout.write('locked\\n');setInterval(()=>{},1000);
      `,
          lock,
        ],
        { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } },
      );
      const ready = Promise.race([
        once(child.stdout!, 'data'),
        once(child, 'exit').then(() => {
          throw Error('lock child exited');
        }),
      ]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          ready,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('lock child timeout')), 3000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      await assert.rejects(
        new AttachmentExtractionCache(root, 'synthetic').resolveCurrent(
          'a.pdf',
          identity(),
          authority,
          extractor,
        ),
        /INDEX_UNAVAILABLE/,
      );
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      child = undefined;
      const recovered = await new AttachmentExtractionCache(root, 'synthetic').resolveCurrent(
        'a.pdf',
        identity(),
        authority,
        extractor,
      );
      assert.equal(recovered.route, 'cache');
      assert.equal(calls, 1);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    }
  });
});
test('P1.1b incompatible or unknown writer and symlinked key refused', async () => {
  await fixture(async (root, cache, base) => {
    const extractor: AttachmentExtractor = { extract: async (input) => empty(root, input) };
    await cache.resolveCurrent('a.pdf', identity(), authority, extractor);
    await writeFile(join(cache.dir, 'write-lock'), 'unknown', { mode: 0o600 });
    await assert.rejects(cache.resolveCurrent('a.pdf', identity(), authority, extractor));
    await rm(join(cache.dir, 'write-lock'));
    await rm(join(cache.dir, 'key'));
    await symlink(join(base, 'outside-key'), join(cache.dir, 'key'));
    await assert.rejects(cache.resolveCurrent('a.pdf', identity(), authority, extractor));
  });
});
test('P1.5 wrong root is refused and unchanged deterministic failure is reused until retry window', async () => {
  await fixture(async (root, cache) => {
    await assert.rejects(
      cache.resolveCurrent('a.pdf', identity(), authority, {
        extract: async (input) => {
          const reply = empty(root, input);
          reply.source!.scopeId = hash('foreign');
          return reply;
        },
      }),
    );
    let calls = 0;
    const failed: AttachmentExtractor = {
      extract: async () => {
        calls++;
        return {
          protocolVersion: 5,
          requestId: 'a'.repeat(48),
          operation: 'extract',
          status: 'failed',
          source: null,
          error: 'EXTRACTION_FAILED',
        };
      },
    };
    assert.equal(
      (await cache.resolveCurrent('a.pdf', identity(), authority, failed)).value.reply.status,
      'failed',
    );
    assert.equal(
      (await cache.resolveCurrent('a.pdf', identity(), authority, failed)).route,
      'cache',
    );
    assert.equal(
      calls,
      1,
      'restart/reconcile must not reinvoke a deterministic failure for unchanged bytes',
    );
  });
});

test('only typed host pressure is persisted; unrelated refusals remain exceptions', async () => {
  await fixture(async (root, cache) => {
    for (const error of [
      new RuntimeAdmissionError('configuration'),
      new IngestError('ADVANCED_RESOURCE_REFUSED'),
      new IngestError('ADVANCED_CANCELLED'),
      new IngestError('SOURCE_STALE'),
    ]) {
      await assert.rejects(
        cache.resolveCurrent('a.pdf', identity(), authority, {
          async extract() {
            throw error;
          },
        }),
        (actual) => actual === error,
      );
    }
    await assert.rejects(readFile(join(cache.dir, 'manifest')), { code: 'ENOENT' });
    const result = await cache.resolveCurrent('a.pdf', identity(), authority, {
      async extract() {
        throw new RuntimeAdmissionError('pressure');
      },
    });
    assert.equal(result.value.reply.status, 'failed');
    assert.equal(result.value.reply.source, null);
    assert.equal(result.value.retry?.attempts, 1);
    const recovered = await new AttachmentExtractionCache(root, 'synthetic').resolveCurrent(
      'a.pdf',
      identity(),
      authority,
      {
        async extract() {
          assert.fail('early retry');
        },
      },
    );
    assert.equal(recovered.route, 'cache');
    assert.deepEqual(recovered.value, result.value);
  });
});

test('host pressure cannot persist a result after original mutation or authority retirement', async () => {
  for (const scenario of ['mutation', 'retirement'] as const) {
    await fixture(async (root, cache) => {
      let live = true;
      await assert.rejects(
        cache.resolveCurrent(
          'a.pdf',
          identity(),
          { ...authority, current: () => live },
          {
            async extract() {
              if (scenario === 'mutation') await writeFile(join(root.path, 'a.pdf'), 'changed');
              else live = false;
              throw new RuntimeAdmissionError('pressure');
            },
          },
        ),
        /SOURCE_CHANGED/,
      );
      await assert.rejects(readFile(join(cache.dir, 'manifest')), { code: 'ENOENT' });
    });
  }
});
