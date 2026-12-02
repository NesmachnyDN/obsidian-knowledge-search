import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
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
