/** Host-side declaration resolution only. No persistence or source authorization here. */
import { StandaloneError } from './shared';
import { isDigest, isRecord, validVaultRelativePath } from './source-contracts';
import {
  attachmentFormat,
  TEXT_ENCODING_PROFILES,
  type TextEncodingProfile,
} from './document-formats';

export const TEXT_DECLARATION_SCHEMA = 'oks-text-encoding-declaration-v1' as const;
export type TextEncodingDeclaration = Readonly<{
  schema: typeof TEXT_DECLARATION_SCHEMA;
  rootId: string;
  sourceId: string;
  sha256: string;
  encoding: 'cp1251';
}>;

export function resolveTextProfile(
  rootId: string,
  sourceId: string,
  digest: string,
  declaration: unknown,
): TextEncodingProfile {
  if (!isDigest(rootId) || !isDigest(digest) || !validVaultRelativePath(sourceId))
    throw new StandaloneError('INVALID_REQUEST');
  const format = attachmentFormat(sourceId);
  if (format !== 'txt' && format !== 'csv') throw new StandaloneError('INVALID_REQUEST');
  if (declaration === undefined) return TEXT_ENCODING_PROFILES[format].utf8;
  if (
    !isRecord(declaration) ||
    Object.keys(declaration).length !== 5 ||
    !['schema', 'rootId', 'sourceId', 'sha256', 'encoding'].every((key) =>
      Object.hasOwn(declaration, key),
    ) ||
    declaration.schema !== TEXT_DECLARATION_SCHEMA ||
    declaration.rootId !== rootId ||
    declaration.sourceId !== sourceId ||
    declaration.sha256 !== digest ||
    declaration.encoding !== 'cp1251'
  )
    throw new StandaloneError('INVALID_REQUEST');
  return TEXT_ENCODING_PROFILES[format].cp1251;
}
