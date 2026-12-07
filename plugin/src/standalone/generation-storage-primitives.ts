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

const atomicStagePrefix = '.stage-';

/** Only names emitted by atomicFile's lowercase UUIDv4 generator. */
export function isAtomicFileStageName(name: string): boolean {
  return (
    name.startsWith(atomicStagePrefix) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      name.slice(atomicStagePrefix.length),
    )
  );
}

/** Stage private bytes, atomically rename, then synchronize directory durability. */
export async function atomicFile(
  dir: string,
  name: string,
  data: Buffer,
  beforeRename?: () => void,
  afterRename?: () => void,
): Promise<void> {
  const stage = join(dir, atomicStagePrefix + randomUUID());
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

type PointerName = 'CURRENT' | 'PREVIOUS' | 'INFLIGHT_PREVIOUS';
type PointerReader<P> = (name: PointerName) => Promise<P | null>;
type GenerationReader<P, G> = (pointer: P) => Promise<G>;

function recoverableRollbackError(error: unknown): boolean {
  return (
    error instanceof StandaloneError &&
    (error.code === 'INDEX_CORRUPT' || error.code === 'INDEX_INCOMPATIBLE')
  );
}

/** Authenticate an older rollback without adopting it or hiding a foreign root. */
export async function authenticatedFallback<P extends GenerationPointer<string>>(
  current: P,
  read: PointerReader<P>,
  generation: GenerationReader<P, unknown>,
): Promise<P | null> {
  for (const name of ['INFLIGHT_PREVIOUS', 'PREVIOUS'] as const) {
    try {
      const fallback = await read(name);
      if (fallback && !samePointer(fallback, current)) {
        await generation(fallback);
        return fallback;
      }
    } catch (error) {
      if (error instanceof StandaloneError && error.code === 'VAULT_IDENTITY_CHANGED') throw error;
    }
  }
  return null;
}

/** Preserve the last authenticated rollback until the owning store publishes CURRENT.
 * The writer remains responsible for its own quota, filesystem and durability rules.
 */
export async function prepareRollback<P extends GenerationPointer<string>>(
  current: () => P,
  read: PointerReader<P>,
  generation: GenerationReader<P, unknown>,
  write: (name: 'PREVIOUS' | 'INFLIGHT_PREVIOUS', bytes: Buffer) => Promise<void>,
): Promise<void> {
  await generation(current());
  let inFlight: P | null;
  try {
    inFlight = await read('INFLIGHT_PREVIOUS');
  } catch (error) {
    if (!recoverableRollbackError(error)) throw error;
    inFlight = null;
  }
  if (inFlight && !samePointer(inFlight, current())) {
    try {
      await generation(inFlight);
    } catch (error) {
      if (!recoverableRollbackError(error)) throw error;
      inFlight = null;
    }
  }
  if (inFlight && !samePointer(inFlight, current())) {
    let saved: P | null;
    try {
      saved = await read('PREVIOUS');
    } catch {
      saved = null;
    }
    if (!samePointer(saved, inFlight))
      await write('PREVIOUS', Buffer.from(JSON.stringify(inFlight)));
  }
  if (!(await read('PREVIOUS'))) await write('PREVIOUS', Buffer.from(JSON.stringify(current())));
  await write('INFLIGHT_PREVIOUS', Buffer.from(JSON.stringify(current())));
}

/** A rejected rename may already have published CURRENT. Authenticate both
 * slots, promote synchronously at the last observation, or seal uncertainty
 * before yielding to the caller. A confirmed old CURRENT rethrows the exact
 * original error; only the owning store may clean its staged generation.
 */
export async function authenticateRejectedRename<P extends GenerationPointer<string>, G>(
  error: unknown,
  pointer: P,
  current: () => P | null,
  read: PointerReader<P>,
  generation: GenerationReader<P, G>,
  promote: (verified: G) => void,
  sealUncertainty: () => void,
): Promise<void> {
  try {
    const observed = await read('CURRENT');
    if (samePointer(observed, pointer)) {
      const verified = await generation(pointer);
      const rollback = await read('INFLIGHT_PREVIOUS');
      if (!samePointer(rollback, current()))
        throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
      if (rollback) await generation(rollback);
      promote(verified);
    } else if (samePointer(observed, current())) {
      if (observed) await generation(observed);
      throw error;
    } else throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
  } catch (observationError) {
    if (observationError === error) throw error;
    sealUncertainty();
    throw new StandaloneError('INDEX_PUBLICATION_UNCERTAIN');
  }
}
