import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAdvancedGenerationName,
  isAdvancedStageName,
  validAdvancedDirectoryNames,
} from '../plugin/src/advanced/storage';
import { decodeGenerationPointer } from '../plugin/src/standalone/generation-storage-primitives';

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
