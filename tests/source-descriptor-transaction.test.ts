import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import {
  captureHardSearchScope,
  defaultHardSearchScope,
} from '../plugin/src/standalone/hard-search-scope';
import { asynchronousGate } from './helpers/standalone-fixture';

const relative = 'a/b/note.md';
async function nestedFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-descriptor-')));
  await mkdir(join(root, 'a', 'b'), { recursive: true });
  await writeFile(join(root, relative), 'synthetic original');
  const retirement = new AbortController();
  const scope = captureHardSearchScope(defaultHardSearchScope());
  const reader = await BoundedVaultReader.openWithScope(root, () => [relative], {
    ...scope,
    current: () => !retirement.signal.aborted,
    retirementSignal: retirement.signal,
  });
  return { root, reader, retirement };
}

test(
  'retirement during descriptor rewalk stops further traversal and waits for physical close',
  { timeout: 5000 },
  async (t) => {
    const { root, reader, retirement } = await nestedFixture();
    const rewalk = asynchronousGate(),
      closing = asynchronousGate();
    const opened: string[] = [],
      closed: string[] = [];
    let denied: Promise<void> | undefined;
    try {
      const original = fs.open;
      t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
        const handle = await original(...args);
        const path = String(args[0]);
        const id = String(opened.length);
        opened.push(path);
        const close = handle.close.bind(handle);
        t.mock.method(handle, 'close', async () => {
          if (path.endsWith('/note.md')) {
            closing.enter();
            await closing.held;
          }
          await close();
          closed.push(id);
        });
        if (opened.filter((p) => p.endsWith('/a')).length === 2 && path.endsWith('/a')) {
          rewalk.enter();
          await rewalk.held;
        }
        return handle;
      });
      denied = assert.rejects(reader.readVerifiedOriginal(relative), /SEARCH_SCOPE_INVALID/);
      await rewalk.entered;
      retirement.abort();
      let drained = false;
      const drain = reader.drainRetired().then(() => {
        drained = true;
      });
      rewalk.release();
      await closing.entered;
      assert.equal(drained, false);
      assert.equal(opened.length, 5);
      await assert.rejects(reader.read(relative), /SEARCH_SCOPE_INVALID/);
      closing.release();
      await denied;
      await drain;
      assert.equal(drained, true);
      assert.equal(closed.length, opened.length);
      assert.equal(new Set(closed).size, opened.length);
    } finally {
      rewalk.release();
      closing.release();
      await denied?.catch(() => undefined);
      t.mock.restoreAll();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test('descriptor rewalk rejects a substituted symlink even with unchanged original bytes', async (t) => {
  const { root, reader } = await nestedFixture();
  try {
    const original = fs.open;
    let replaced = false;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await original(...args);
      if (String(args[0]).endsWith('/note.md')) {
        const read = handle.read.bind(handle);
        t.mock.method(handle, 'read', async (...readArgs: unknown[]) => {
          const result = await Reflect.apply(read, handle, readArgs);
          if (!replaced) {
            replaced = true;
            await rename(join(root, 'a', 'b'), join(root, 'a', 'moved'));
            await symlink('moved', join(root, 'a', 'b'));
          }
          return result;
        });
      }
      return handle;
    });
    await assert.rejects(reader.readVerifiedOriginal(relative), /SOURCE_REJECTED/);
    assert.equal(replaced, true);
  } finally {
    t.mock.restoreAll();
    await rm(root, { recursive: true, force: true });
  }
});
