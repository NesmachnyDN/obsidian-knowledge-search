import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readAttachmentSource, trustedVaultRoot } from '../plugin/src/advanced/source';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
} from '../plugin/src/standalone/hard-search-scope';
import { BOUNDS } from '../plugin/src/standalone/shared';
import { ATTACHMENT_SOURCE_BYTES } from '../plugin/src/standalone/document-formats';

test('P1.5 attachment readers select and enforce finite format-specific source caps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oks-p15-source-'));
  try {
    const trusted = await trustedVaultRoot(root);
    for (const [format, limit] of Object.entries(ATTACHMENT_SOURCE_BYTES)) {
      const path = `sample.${format}`;
      await writeFile(join(root, path), 'x');
      assert.equal((await readAttachmentSource(trusted, path)).bytes.byteLength, 1, path);
      // Sparse files exercise stat-time refusal without allocating the cap.
      await truncate(join(root, path), limit + 1);
      await assert.rejects(readAttachmentSource(trusted, path), /SOURCE_REJECTED/, path);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P1.5 mixed reader admits Markdown and format-specific attachments without bypassing scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oks-p15-mixed-source-'));
  const retirement = new AbortController();
  try {
    const paths = ['note.md', 'sample.pdf', 'excluded.pdf'];
    for (const path of paths) await writeFile(join(root, path), 'x');
    const scope = captureHardSearchScope({
      version: HARD_SEARCH_SCOPE_VERSION,
      excludedFolders: [],
      excludedFiles: ['excluded.pdf'],
    });
    const reader = await BoundedVaultReader.openWithScope(
      root,
      () => paths,
      { ...scope, current: () => !retirement.signal.aborted, retirementSignal: retirement.signal },
      true,
    );
    assert.deepEqual(await reader.list(), ['note.md', 'sample.pdf']);
    assert.equal((await reader.read('note.md')).byteLength, 1);
    assert.equal((await reader.read('sample.pdf')).byteLength, 1);
    await assert.rejects(reader.read('excluded.pdf'), /SEARCH_SCOPE_RESTRICTED/);
    await truncate(join(root, 'note.md'), BOUNDS.fileBytes + 1);
    await assert.rejects(reader.read('note.md'), /SOURCE_REJECTED/);
  } finally {
    retirement.abort();
    await rm(root, { recursive: true, force: true });
  }
});
