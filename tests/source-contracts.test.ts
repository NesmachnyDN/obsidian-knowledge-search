import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as publicContracts from '../plugin/src/standalone/contracts';
import * as leaf from '../plugin/src/standalone/source-contracts';

test('legacy contract exports retain one canonical implementation', () => {
  assert.deepEqual(
    [
      publicContracts.hash,
      publicContracts.isDigest,
      publicContracts.isRecord,
      publicContracts.validVaultRelativePath,
      publicContracts.validPath,
      publicContracts.validDocumentPath,
      publicContracts.validProperty,
    ],
    [
      leaf.hash,
      leaf.isDigest,
      leaf.isRecord,
      leaf.validVaultRelativePath,
      leaf.validPath,
      leaf.validDocumentPath,
      leaf.validProperty,
    ],
  );
});

test('neutral source contracts retain path, digest and typed-property admission', () => {
  assert.equal(leaf.isDigest(leaf.hash('synthetic')), true);
  assert.equal(leaf.isDigest('A'.repeat(64)), false);
  assert.equal(leaf.validPath('folder/Note.MD'), true);
  assert.equal(leaf.validDocumentPath('folder/report.pdf'), true);
  for (const path of ['../note.md', '/note.md', 'a//note.md', '.hidden/note.md', 'a\\note.md']) {
    assert.equal(leaf.validDocumentPath(path), false);
  }
  assert.equal(leaf.validProperty({ key: 'day', valueType: 'date', value: '2024-02-29' }), true);
  assert.equal(leaf.validProperty({ key: 'day', valueType: 'date', value: '2023-02-29' }), false);
  const predicate = { key: 'tags', valueType: 'list', value: 'tag', operator: 'contains' };
  assert.equal(leaf.validProperty(predicate, true), true);
  assert.equal(leaf.validProperty(predicate), false);
});
