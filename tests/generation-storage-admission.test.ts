import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isAdvancedGenerationName,
  isAdvancedStageName,
  validAdvancedDirectoryNames,
} from '../plugin/src/advanced/storage';
import {
  decodeGenerationPointer,
  readBounded,
} from '../plugin/src/standalone/generation-storage-primitives';

test('advanced store names preserve exact lower-case patterns and capacity', () => {
  const gen = 'a'.repeat(64) + '.json';
  const stage = '.stage-' + '0'.repeat(36);
  assert.equal(isAdvancedGenerationName(gen), true);
  assert.equal(isAdvancedStageName(stage), true);
  assert.equal(validAdvancedDirectoryNames(['CURRENT', gen, stage]), true);
  assert.equal(validAdvancedDirectoryNames(Array(12).fill(gen)), true);
  assert.equal(validAdvancedDirectoryNames(Array(13).fill(gen)), false);
  for (const bad of ['PREVIOUS', gen.toUpperCase(), '../' + gen, '.stage-1', 'unrelated']) {
    assert.equal(validAdvancedDirectoryNames([bad]), false);
  }
});

test('standalone pointer decoding preserves corruption and root-identity precedence', () => {
  const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
  assert.deepEqual(decodeGenerationPointer(bytes({ rootId: 'root', extra: 1 }), 'root'), {
    rootId: 'root',
    extra: 1,
  });
  assert.equal(decodeGenerationPointer(bytes(null), 'root'), null);
  assert.throws(
    () => decodeGenerationPointer(bytes({ rootId: 'foreign' }), 'root'),
    /VAULT_IDENTITY_CHANGED/,
  );
  assert.throws(() => decodeGenerationPointer(bytes({}), 'root'), /VAULT_IDENTITY_CHANGED/);
  assert.throws(() => decodeGenerationPointer(Buffer.from('{broken'), 'root'), /INDEX_CORRUPT/);
  assert.throws(() => decodeGenerationPointer(Buffer.from([0xff]), 'root'), /INDEX_CORRUPT/);
});

test('shared generation read enforces size, regular-file and single-link admission', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oks-generation-read-'));
  try {
    const path = join(dir, 'generation');
    const alias = join(dir, 'alias');
    assert.equal(await readBounded(path, 3), null);
    await writeFile(path, 'abc');
    assert.deepEqual(await readBounded(path, 3), Buffer.from('abc'));
    await assert.rejects(readBounded(path, 2), /INDEX_CORRUPT/);
    await assert.rejects(readBounded(dir, 3), /INDEX_CORRUPT/);
    await symlink(path, alias);
    await assert.rejects(readBounded(alias, 3), { code: 'ELOOP' });
    await rm(alias);
    await link(path, alias);
    await assert.rejects(readBounded(path, 3), /INDEX_CORRUPT/);
    await rm(alias);
    await writeFile(path, '');
    await assert.rejects(readBounded(path, 3), /INDEX_CORRUPT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
