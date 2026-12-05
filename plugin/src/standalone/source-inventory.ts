import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { BOUNDS, StandaloneError, validPath, validDocumentPath } from './contracts';
import {
  originalVersionId,
  sameLifecycleProof,
  type DescriptorLifecycleProof,
} from './source-proof';
import { regularOriginal, sameDirectory, versionFields } from './source-stat';

type InventoryObservation = { files: Map<string, string[]>; directories: Map<string, string[]> };
type InventoryPort = Readonly<{
  root: string;
  rootId: string;
  device: number;
  inode: number;
  enumerate(): string[];
  rootCheck(): Promise<void>;
  readLifecycleProof(path: string): Promise<DescriptorLifecycleProof>;
}>;
export type CompleteMarkdownInventory = Readonly<{
  rootId: string;
  sources: readonly DescriptorLifecycleProof[];
}>;

/** Internal observation of the full Markdown domain only. The reader owns
 * admission; proof reads return through its existing authenticated path. */
export async function observeMarkdownInventory(
  port: InventoryPort,
  signal?: AbortSignal,
): Promise<CompleteMarkdownInventory> {
  const check = (): void => {
    if (signal?.aborted) throw new StandaloneError('INVENTORY_CANCELLED');
  };
  const first = await walkSupportedMarkdown(port, check);
  const paths = [...first.files.keys()].sort();
  if (!equalPaths(paths, nativePaths(port, check))) throw new StandaloneError('SOURCE_CHANGED');
  const proofs: DescriptorLifecycleProof[] = [];
  for (const path of paths) {
    check();
    const proof = await port.readLifecycleProof(path);
    // Bind the protected read to the same metadata observed in the walk.
    if (
      proof.version.versionId !==
      originalVersionId(port.rootId, path, proof.version.sha256, first.files.get(path)!)
    )
      throw new StandaloneError('SOURCE_CHANGED');
    proofs.push(proof);
  }
  const recheck = async (): Promise<void> => {
    if (!equalPaths(paths, nativePaths(port, check))) throw new StandaloneError('SOURCE_CHANGED');
    const observed = await walkSupportedMarkdown(port, check);
    if (
      !equalMap(first.files, observed.files) ||
      !equalMap(first.directories, observed.directories)
    )
      throw new StandaloneError('SOURCE_CHANGED');
  };
  await recheck();
  for (let i = 0; i < paths.length; i++) {
    check();
    if (!sameLifecycleProof(proofs[i]!, await port.readLifecycleProof(paths[i]!)))
      throw new StandaloneError('SOURCE_CHANGED');
  }
  await recheck();
  await port.rootCheck();
  check();
  return Object.freeze({ rootId: port.rootId, sources: Object.freeze(proofs) });
}
function nativePaths(port: InventoryPort, check: () => void): string[] {
  check();
  let paths: string[];
  try {
    paths = port.enumerate();
  } catch {
    throw new StandaloneError('SOURCE_REJECTED');
  }
  if (!Array.isArray(paths) || paths.length > BOUNDS.practicalSources)
    throw new StandaloneError('SOURCE_LIMIT');
  if (!paths.every(validPath) || new Set(paths).size !== paths.length)
    throw new StandaloneError('SOURCE_REJECTED');
  return [...paths].sort();
}
const equalPaths = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((path, index) => path === b[index]);
const equalMap = (a: Map<string, string[]>, b: Map<string, string[]>): boolean =>
  a.size === b.size &&
  [...a].every(([path, fields]) => {
    const other = b.get(path);
    return other !== undefined && equalPaths(fields, other);
  });
async function walkSupportedMarkdown(
  port: InventoryPort,
  check: () => void,
): Promise<InventoryObservation> {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const files = new Map<string, string[]>(),
    directories = new Map<string, string[]>();
  const identities = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let total = 0;
  const walk = async (
    directory: Awaited<ReturnType<typeof open>>,
    prefix: string,
    depth: number,
  ): Promise<void> => {
    check();
    if (depth > BOUNDS.inventoryDepth) throw new StandaloneError('SOURCE_LIMIT');
    const before = await directory.stat({ bigint: true });
    recordDirectoryIdentity(before, port.device, identities);
    const descriptor = '/proc/self/fd/' + directory.fd;
    // Stream entries with bounded buffering rather than allocating a complete
    // readdir result before checking its length. Reject undecodable names.
    // Node supports raw Buffer names at runtime; current @types/node omits
    // that encoding for opendir. The runtime result is checked below.
    const entries = await opendir(descriptor, {
      encoding: 'buffer' as BufferEncoding,
      bufferSize: 16,
    });
    let count = 0;
    try {
      for (;;) {
        check();
        const entry = await entries.read();
        if (!entry) break;
        if (++count > BOUNDS.inventoryDirectoryEntries || ++total > BOUNDS.inventoryEntries)
          throw new StandaloneError('SOURCE_LIMIT');
        const name = decodeEntryName(entry.name, decoder);
        if (name.startsWith('.')) continue;
        const relative = prefix + name;
        const descriptorPath = descriptor + '/' + name;
        const info = await lstat(descriptorPath, { bigint: true });
        if (info.isDirectory() && !info.isSymbolicLink()) {
          await walkChild(info, relative, descriptorPath, flags, depth, walk);
        } else {
          recordMarkdownFile(info, relative, files);
        }
      }
    } finally {
      await entries.close();
    }
    const after = await directory.stat({ bigint: true });
    const expectedPath = prefix ? join(port.root, prefix.slice(0, -1)) : port.root;
    if (!sameDirectory(before, after) || (await readlink(descriptor)) !== expectedPath)
      throw new StandaloneError('SOURCE_CHANGED');
    directories.set(prefix, versionFields(after));
  };
  let root: Awaited<ReturnType<typeof open>> | undefined;
  try {
    check();
    await port.rootCheck();
    root = await open(port.root, flags);
    const info = await root.stat({ bigint: true });
    if (info.dev !== BigInt(port.device) || info.ino !== BigInt(port.inode))
      throw new StandaloneError('VAULT_IDENTITY_CHANGED');
    await walk(root, '', 0);
    await port.rootCheck();
    check();
    return { files, directories };
  } catch (cause) {
    if (cause instanceof StandaloneError) throw cause;
    throw new StandaloneError('SOURCE_REJECTED');
  } finally {
    await root?.close();
  }
}

function recordDirectoryIdentity(
  before: BigIntStats,
  device: number,
  identities: Set<string>,
): void {
  const identity = JSON.stringify([before.dev.toString(), before.ino.toString()]);
  if (
    !before.isDirectory() ||
    before.isSymbolicLink() ||
    before.dev !== BigInt(device) ||
    identities.has(identity)
  )
    throw new StandaloneError('SOURCE_REJECTED');
  identities.add(identity);
}

function decodeEntryName(raw: unknown, decoder: TextDecoder): string {
  if (!Buffer.isBuffer(raw)) throw new StandaloneError('SOURCE_REJECTED');
  const name = decoder.decode(raw);
  if (!name || name.includes('/') || name.includes('\\0'))
    throw new StandaloneError('SOURCE_REJECTED');
  // Canonical validPath excludes hidden paths. Do not follow or read
  // their contents, including Obsidian configuration and Git metadata.
  return name;
}

function recordMarkdownFile(
  info: BigIntStats,
  relative: string,
  files: Map<string, string[]>,
): void {
  // A symlink or special file might conceal another subtree. Never
  // accept it as an ignored attachment.
  if (!info.isFile() || info.isSymbolicLink()) throw new StandaloneError('SOURCE_REJECTED');
  if (!relative.toLowerCase().endsWith('.md')) return;
  if (!validPath(relative) || !regularOriginal(info) || files.has(relative))
    throw new StandaloneError('SOURCE_REJECTED');
  if (
    info.size < 0n ||
    info.size > BigInt(BOUNDS.fileBytes) ||
    files.size >= BOUNDS.practicalSources
  )
    throw new StandaloneError('SOURCE_LIMIT');
  files.set(relative, versionFields(info));
}

async function walkChild(
  info: BigIntStats,
  relative: string,
  descriptorPath: string,
  flags: number,
  depth: number,
  walk: (
    directory: Awaited<ReturnType<typeof open>>,
    prefix: string,
    depth: number,
  ) => Promise<void>,
): Promise<void> {
  if (!validPath(relative + '/x.md')) throw new StandaloneError('SOURCE_REJECTED');
  const child = await open(descriptorPath, flags);
  try {
    if (!sameDirectory(info, await child.stat({ bigint: true })))
      throw new StandaloneError('SOURCE_CHANGED');
    await walk(child, relative + '/', depth + 1);
  } finally {
    await child.close();
  }
}

/** Validate native search enumeration without granting scope or original access. */
export function validateSearchEnumeration(files: string[], attachments: boolean): void {
  if (!Array.isArray(files) || files.length > BOUNDS.practicalSources)
    throw new StandaloneError('SOURCE_LIMIT');
  if (
    !files.every(attachments ? validDocumentPath : validPath) ||
    new Set(files).size !== files.length
  )
    throw new StandaloneError('SOURCE_REJECTED');
}
