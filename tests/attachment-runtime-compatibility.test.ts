import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import { trustedVaultRoot } from '../plugin/src/advanced/source';
import { createVerifiedAttachmentPort } from '../plugin/src/standalone/attachment-port';
import { hash } from '../plugin/src/standalone/contracts';
import { IngestError } from '../plugin/src/advanced/protocol';
import { RuntimeAdmissionError } from '../plugin/src/advanced/runtime-admission';
import { SOURCE_FULL_AUDIT_INTERVAL_MS } from '../plugin/src/standalone/shared';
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

for (const reason of ['pressure', 'configuration', 'unknown'] as const) {
  test(`resource refusal recovery is demand-driven and bounded: ${reason}`, async () => {
    const vault = await mkdtemp(join(tmpdir(), 'oks-runtime-retry-'));
    const root = await trustedVaultRoot(vault);
    const runner = new AdvancedIngestRunner();
    let attempts = 0,
      clock = 0;
    const identity = { buildId: hash('build'), runtimeId: hash('runtime') };
    runner.verifyExtractionRuntime = async () => {
      if (++attempts <= 2) {
        if (reason === 'unknown') throw new IngestError('ADVANCED_RESOURCE_REFUSED');
        throw new RuntimeAdmissionError(reason);
      }
      return identity;
    };
    const port = createVerifiedAttachmentPort(
      root,
      'synthetic',
      { enabled: true, entry: '/synthetic/entry.py', interpreter: '/synthetic/python' },
      runner,
      () => clock,
    );
    const authority = { current: () => true, allows: () => true };
    const signal = new AbortController().signal;
    const admit = () => port.projectionCompatibility(authority, signal);
    try {
      await assert.rejects(admit(), /ADVANCED_RESOURCE_REFUSED/);
      clock = SOURCE_FULL_AUDIT_INTERVAL_MS - 1;
      await assert.rejects(admit());
      assert.equal(attempts, 1);
      clock++;
      await assert.rejects(admit());
      assert.equal(attempts, reason === 'configuration' ? 1 : 2);
      clock += SOURCE_FULL_AUDIT_INTERVAL_MS;
      if (reason === 'pressure') {
        await Promise.all([admit(), admit()]);
        assert.equal(attempts, 3);
      } else {
        await assert.rejects(admit(), /ATTACHMENT_UNAVAILABLE/);
        assert.equal(attempts, reason === 'configuration' ? 1 : 2);
      }
    } finally {
      await port.close();
      await rm(vault, { recursive: true, force: true });
    }
  });
}
