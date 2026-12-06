/** Canonical port/cache/projection smoke, not a real worker or migration qualification. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readAttachmentSource,
  trustedVaultRoot,
  type TrustedVaultRoot,
} from '../plugin/src/advanced/source';
import { canonical, canonicalFrame } from '../plugin/src/advanced/protocol';
import {
  extractionRequest,
  parseExtractionFrame,
  type ExtractionRequest,
} from '../plugin/src/advanced/extraction-protocol';
import {
  createBoundAttachmentPort,
  type AttachmentBinding,
} from '../plugin/src/standalone/attachment-port';
import { attachmentRoute } from '../plugin/src/standalone/attachment-extraction';
import {
  TEXT_ENCODING_PROFILES as P,
  type TextEncodingProfile,
} from '../plugin/src/standalone/document-formats';
import {
  TEXT_DECLARATION_SCHEMA,
  resolveTextProfile,
  type TextEncodingDeclaration,
} from '../plugin/src/standalone/text-encoding-policy';
import { parseNativeText } from '../plugin/src/standalone/native-text/parser';
import { hash } from '../plugin/src/standalone/source-contracts';
import { projectTextCandidate } from '../benchmarks/multiformat/csv-comparison/project';

const sourceId = 'sample.txt';
const bytes = Uint8Array.of(0xc3, 0xa9);
const digest = hash(bytes);
const authority = { current: () => true, allows: (path: string) => path === sourceId };
const declarationFor = (rootId: string): TextEncodingDeclaration => ({
  schema: TEXT_DECLARATION_SCHEMA,
  rootId,
  sourceId,
  sha256: digest,
  encoding: 'cp1251',
});

test('explicit declaration binds root, canonical source, current digest and schema; invalid never falls back', () => {
  const rootId = hash('test-root');
  const declaration = declarationFor(rootId);
  assert.equal(resolveTextProfile(rootId, sourceId, digest, undefined), P.txt.utf8);
  assert.equal(resolveTextProfile(rootId, sourceId, digest, declaration), P.txt.cp1251);
  for (const invalid of [
    null,
    {},
    { ...declaration, rootId: hash('other') },
    { ...declaration, sha256: hash('old') },
    { ...declaration, sourceId: 'other.txt' },
    { ...declaration, schema: 'unknown' },
    { ...declaration, encoding: 'guess' },
    { ...declaration, extra: true },
  ])
    assert.throws(() => resolveTextProfile(rootId, sourceId, digest, invalid), /INVALID_REQUEST/);
  assert.throws(
    () => resolveTextProfile(rootId, '../sample.txt', digest, undefined),
    /INVALID_REQUEST/,
  );
  assert.throws(
    () => resolveTextProfile(rootId, 'sample.pdf', digest, undefined),
    /INVALID_REQUEST/,
  );
});

test('new profile admits matching canonical reply but not external Python request', () => {
  const scopeId = hash('scope');
  const requestId = 'a'.repeat(48);
  const request: ExtractionRequest = {
    protocolVersion: 5,
    requestId,
    operation: 'extract',
    rootPath: '/synthetic',
    sourcePath: sourceId,
    scopeId,
    expectedSha256: digest,
    profileId: P.txt.cp1251,
    deadlineUnixMs: 1,
  };
  const reply = projectTextCandidate(
    { sourceId, scopeId, requestId, raw: bytes, digest },
    P.txt.cp1251,
    parseNativeText(bytes, P.txt.cp1251),
  );
  const frame = canonicalFrame(reply, 1024 * 1024);
  assert.equal(attachmentRoute(sourceId)?.profileId, 'oks-txt-native-v1');
  assert.throws(() => extractionRequest(request));
  assert.equal(parseExtractionFrame(frame, request).source?.blocks[0]?.originalText, 'Г©');
  for (const mismatch of [P.txt.utf8, P.csv.cp1251, 'oks-txt-native-v1'] as const)
    assert.throws(() => parseExtractionFrame(frame, { ...request, profileId: mismatch }));
  assert.throws(() => parseExtractionFrame(frame, { ...request, sourcePath: '../sample.txt' }));
});

async function withSource(action: (root: TrustedVaultRoot) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'oks-versioned-text-'));
  const vault = join(base, 'vault');
  const xdg = join(base, 'data');
  const previous = process.env.XDG_DATA_HOME;
  try {
    await mkdir(vault, { mode: 0o700 });
    await mkdir(xdg, { mode: 0o700 });
    process.env.XDG_DATA_HOME = xdg;
    await writeFile(join(vault, sourceId), bytes);
    await action(await trustedVaultRoot(vault));
  } finally {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
    await rm(base, { recursive: true, force: true });
  }
}

function syntheticBinding(root: TrustedVaultRoot, declaration?: TextEncodingDeclaration) {
  const stats = { calls: 0, stops: 0 };
  const binding: AttachmentBinding = {
    identity(path, sha256) {
      const profileId = resolveTextProfile(root.id, path, sha256, declaration);
      return {
        schema: 'oks-p1-attachment-cache-v1',
        profileId,
        optionsDigest: hash(canonical([TEXT_DECLARATION_SCHEMA, profileId, 'native-text-pilot'])),
        buildId: hash('synthetic-build'),
        runtimeId: hash('synthetic-runtime'),
      };
    },
    async extract(input) {
      stats.calls++;
      const current = await readAttachmentSource(root, input.sourceId);
      assert.equal(current.sha256, input.sha256);
      const profile = input.profileId as TextEncodingProfile;
      return projectTextCandidate(
        {
          sourceId: input.sourceId,
          scopeId: root.id,
          requestId: 'b'.repeat(48),
          raw: current.bytes,
          digest: current.sha256,
        },
        profile,
        parseNativeText(current.bytes, profile),
      );
    },
    async stop() {
      stats.stops++;
    },
  };
  return { binding, stats };
}

test('canonical cache/reopen binds selected policy even for identical bytes; old evidence rejected', async () => {
  await withSource(async (root) => {
    const strict = syntheticBinding(root);
    const declared = syntheticBinding(root, declarationFor(root.id));
    const signal = new AbortController().signal;
    const first = createBoundAttachmentPort(root, 'synthetic', strict.binding);
    const old = await first.parse(sourceId, bytes, authority, signal);
    assert.equal(old.blocks[0]?.originalText, 'é');
    await first.verify(old, bytes, authority);
    await first.close();
    const port = createBoundAttachmentPort(root, 'synthetic', declared.binding);
    try {
      const compatible = await port.projectionCompatibility(authority, signal);
      assert.equal(compatible(old), false);
      const current = await port.parse(sourceId, bytes, authority, signal);
      assert.equal(current.profileId, P.txt.cp1251);
      assert.equal(current.blocks[0]?.originalText, 'Г©');
      assert.notEqual(current.blocks[0]?.blockId, old.blocks[0]?.blockId);
      assert.equal(compatible(current), true);
      await assert.rejects(port.verify(old, bytes, authority), /INDEX_INCOMPATIBLE/);
      await port.verify(current, bytes, authority);
      assert.equal(declared.stats.calls, 1);
      await port.close();
      const reopened = createBoundAttachmentPort(root, 'synthetic', declared.binding);
      try {
        assert.deepEqual(await reopened.parse(sourceId, bytes, authority, signal), current);
        assert.equal(declared.stats.calls, 1);
        await reopened.verify(current, bytes, authority);
      } finally {
        await reopened.close();
      }
    } finally {
      await port.close();
    }
  });
});

test('stale declaration, scope denial and original-byte race do not invoke parser or publish cache', async () => {
  await withSource(async (root) => {
    const { binding, stats } = syntheticBinding(root, declarationFor(root.id));
    const port = createBoundAttachmentPort(root, 'synthetic', binding);
    const signal = new AbortController().signal;
    try {
      await assert.rejects(
        port.parse(sourceId, bytes, { ...authority, allows: () => false }, signal),
      );
      const changed = Buffer.from('new version');
      await writeFile(join(root.path, sourceId), changed);
      await assert.rejects(port.parse(sourceId, changed, authority, signal), /INVALID_REQUEST/);
      await assert.rejects(port.parse(sourceId, bytes, authority, signal), /SOURCE_CHANGED/);
      assert.equal(stats.calls, 0);
      await writeFile(join(root.path, sourceId), bytes);
      const stopped = new AbortController();
      stopped.abort();
      await assert.rejects(port.parse(sourceId, bytes, authority, stopped.signal));
      assert.equal(stats.calls, 0);
      const current = await port.parse(sourceId, bytes, authority, signal);
      assert.equal(stats.calls, 1);
      assert.equal(current.extractionStatus, 'ok');
    } finally {
      await port.close();
    }
  });
});

test('in-flight cancellation settles the bound extractor and cannot cache its late reply', async () => {
  await withSource(async (root) => {
    const { binding, stats } = syntheticBinding(root);
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const port = createBoundAttachmentPort(root, 'synthetic', {
      ...binding,
      async extract(input) {
        started();
        await pending;
        return binding.extract(input);
      },
      async stop() {
        release();
        await binding.stop();
      },
    });
    try {
      const abort = new AbortController();
      const request = port.parse(sourceId, bytes, authority, abort.signal);
      const rejected = assert.rejects(request, /SOURCE_CHANGED/);
      await running;
      abort.abort();
      await rejected;
      assert.equal(stats.stops, 1);
      const recovered = await port.parse(sourceId, bytes, authority, new AbortController().signal);
      assert.equal(stats.calls, 2, 'late cancelled output must not become a cache hit');
      assert.equal(recovered.blocks[0]?.originalText, 'é');
    } finally {
      await port.close();
    }
  });
});
