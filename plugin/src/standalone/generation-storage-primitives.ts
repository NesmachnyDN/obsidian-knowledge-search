import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from './source-contracts';
import { StandaloneError } from './shared';

export type GenerationPointer<Schema extends string> = {
  schemaVersion: Schema;
  rootId: string;
  generationId: string;
  contentSha256: string;
};

export function samePointer(
  a: GenerationPointer<string> | null,
  b: GenerationPointer<string> | null,
): boolean {
  return a === null || b === null
    ? a === b
    : a.schemaVersion === b.schemaVersion &&
        a.rootId === b.rootId &&
        a.generationId === b.generationId &&
        a.contentSha256 === b.contentSha256;
}

export async function syncDir(path: string): Promise<void> {
  const fd = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}

/** Decode a present pointer before store-specific schema admission. */
export function decodeGenerationPointer(bytes: Uint8Array, rootId: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new StandaloneError('INDEX_CORRUPT');
  }
  if (isRecord(value) && value.rootId !== rootId)
    throw new StandaloneError('VAULT_IDENTITY_CHANGED');
  return value;
}

/** Read a bounded, single-link derivative through a pinned file descriptor. */
export async function readBounded(path: string, max: number): Promise<Buffer | null> {
  let fd;
  try {
    fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const before = await fd.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > max)
      throw new StandaloneError('INDEX_CORRUPT');
    const content = Buffer.alloc(before.size);
    let count = 0;
    while (count < content.length) {
      const { bytesRead } = await fd.read(content, count, content.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    const after = await fd.stat();
    if (
      count !== content.length ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs
    )
      throw new StandaloneError('INDEX_CORRUPT');
    return content;
  } finally {
    await fd.close();
  }
}

/** Stage private bytes, atomically rename, then synchronize directory durability. */
export async function atomicFile(
  dir: string,
  name: string,
  data: Buffer,
  beforeRename?: () => void,
  afterRename?: () => void,
): Promise<void> {
  const stage = join(dir, '.stage-' + randomUUID());
  const fd = await open(
    stage,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await fd.writeFile(data);
      await fd.sync();
    } finally {
      await fd.close();
    }
    // No await may separate this cancellation boundary from rename.
    beforeRename?.();
    await rename(stage, join(dir, name));
    // Rename is already visible. Promote before directory durability can fail.
    afterRename?.();
    await syncDir(dir);
  } catch (e) {
    await fd.close().catch(() => {});
    await unlink(stage).catch(() => {});
    throw e;
  }
}
