import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import { trustedVaultRoot } from '../plugin/src/advanced/source';
import { createVerifiedAttachmentPort } from '../plugin/src/standalone/attachment-port';
import { hash } from '../plugin/src/standalone/contracts';
import type { AttachmentIdentity } from '../plugin/src/standalone/attachment-extraction';

test('admitted runtime supplies exact projection identity without extraction, fenced by scope and cancellation', async () => {
  const vault = await mkdtemp(join(tmpdir(), 'oks-runtime-compatibility-'));
  const root = await trustedVaultRoot(vault);
  const runner = new AdvancedIngestRunner();
  const identity = { buildId: hash('build'), runtimeId: hash('runtime') };
  let admissions = 0;
  runner.verifyExtractionRuntime = async () => {
    admissions++;
    return identity;
  };
  runner.extract = async () => {
    throw Error('unexpected extraction');
  };
  const port = createVerifiedAttachmentPort(
    root,
    'synthetic',
    { enabled: true, entry: '/synthetic/entry.py', interpreter: '/synthetic/python' },
    runner,
  );
  const abort = new AbortController();
  const authority = { current: () => true, allows: (path: string) => path === 'sample.txt' };
  const expected: AttachmentIdentity = {
    ...identity,
    schema: 'oks-p1-attachment-cache-v1',
    profileId: 'oks-txt-native-v1',
    optionsDigest: hash('oks-p1-native-text-no-ocr-v1'),
  };
  try {
    const compatible = await port.projectionCompatibility(authority, abort.signal);
    const doc = { sourceId: 'sample.txt', sha256: hash('bytes'), attachmentIdentity: expected };
    assert.equal(compatible(doc), true);
    for (const key of ['buildId', 'runtimeId', 'optionsDigest'] as const) {
      assert.equal(
        compatible({ ...doc, attachmentIdentity: { ...expected, [key]: hash('wrong') } }),
        false,
      );
    }
    assert.equal(
      compatible({ ...doc, attachmentIdentity: { ...expected, profileId: 'oks-csv-native-v1' } }),
      false,
    );
    assert.equal(compatible({ ...doc, sourceId: 'excluded.txt' }), false);
    const again = await port.projectionCompatibility(authority, abort.signal);
    assert.equal(again(doc), true);
    assert.equal(admissions, 1);
    abort.abort();
    assert.equal(compatible(doc), false);
    await assert.rejects(port.projectionCompatibility(authority, abort.signal));
  } finally {
    await port.close();
    await rm(vault, { recursive: true, force: true });
  }
});
