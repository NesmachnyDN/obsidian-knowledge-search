import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { canonical, sha } from '../../plugin/src/advanced/protocol';
import { hash } from '../../plugin/src/standalone/contracts';
import type { AttachmentPort } from '../../plugin/src/standalone/attachment-port';
import { BoundedVaultReader } from '../../plugin/src/standalone/source';
import { GenerationStore } from '../../plugin/src/standalone/storage';
import { StandaloneEngine } from '../../plugin/src/standalone/engine';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
} from '../../plugin/src/standalone/hard-search-scope';
import { terms } from '../../plugin/src/standalone/markdown-parse';
import { parseMarkdown } from '../../plugin/src/standalone/markdown';
import {
  NATIVE_LOCATOR_VERSION,
  type AttachmentSourceVersion,
  type NativeParsedBlock,
} from '../../plugin/src/standalone/native-document';

export const ROOT = hash('segmented-root');
const PROFILE = 'oks-txt-native-v1' as const;
export const IDENTITY = {
  schema: 'oks-p1-attachment-cache-v1' as const,
  profileId: PROFILE,
  optionsDigest: hash('options'),
  buildId: hash('build'),
  runtimeId: hash('runtime'),
};

function block(sourceId: string, digest: string, order: number, text: string): NativeParsedBlock {
  const locator = {
    locatorVersion: NATIVE_LOCATOR_VERSION,
    locatorKind: 'native' as const,
    sourceVersion: digest,
    blockOrder: order,
    byteStart: null,
    byteEnd: null,
    charStart: null,
    charEnd: null,
    lineStart: null,
    lineEnd: null,
    nativeItemRef: `line:${order + 1}`,
    nativeRepresentation: 'text-line',
    contentLayer: 'body',
    locations: [],
    table: null,
    row: null,
    diagnostics: [],
  };
  return {
    sourceId,
    sourceSha256: digest,
    blockId: sha(canonical([digest, PROFILE, order, 'paragraph', text])),
    order,
    kind: 'paragraph',
    originalText: text,
    headings: [],
    wikiLinks: [],
    clause: null,
    textNature: 'verbatim',
    locator,
    cells: [],
    terms: terms(text),
  };
}
export function document(sourceId: string, texts: string[]): AttachmentSourceVersion {
  const digest = hash(Buffer.from(texts.join('\n'), 'utf8'));
  return {
    sourceId,
    vaultRelativePath: sourceId,
    sha256: digest,
    sourceType: 'txt',
    scopeId: ROOT,
    extractionStatus: 'ok',
    profileId: PROFILE,
    properties: [],
    wikiLinks: [],
    diagnostics: [],
    pageCount: null,
    attachmentIdentity: IDENTITY,
    blocks: texts.map((text, index) => block(sourceId, digest, index, text)),
  };
}

export async function fixture(action: (parent: string) => Promise<void>): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), 'oks-segmented-generation-'));
  try {
    await action(parent);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

export async function nativeTextEngine(
  parent: string,
  texts: string[],
  verify: AttachmentPort['verify'],
  withCard = false,
  attachmentIdentity = IDENTITY,
) {
  const vault = join(parent, 'vault');
  await mkdir(vault, { mode: 0o700 });
  await writeFile(join(vault, 'a.txt'), texts.join('\n'));
  const paths = ['a.txt'];
  if (withCard) {
    await writeFile(join(vault, 'card.md'), '[[a.txt]]\n');
    paths.push('card.md');
  }
  const abort = new AbortController();
  const fixed = captureHardSearchScope({
    version: HARD_SEARCH_SCOPE_VERSION,
    excludedFolders: [],
    excludedFiles: [],
  });
  const reader = await BoundedVaultReader.openWithScope(
    vault,
    () => paths,
    {
      ...fixed,
      current: () => !abort.signal.aborted,
      retirementSignal: abort.signal,
    },
    true,
  );
  const defaultPort: AttachmentPort = {
    parse: async (path, raw) => ({
      ...document(path, Buffer.from(raw).toString('utf8').split('\n')),
      scopeId: reader.rootId,
      attachmentIdentity,
    }),
    projectionCompatibility: async () => () => true,
    verify,
    close: async () => {},
  };
  const open = async (overrides: Partial<AttachmentPort> = {}, provider = reader, now = Date.now) =>
    new StandaloneEngine(
      provider,
      await GenerationStore.open(join(parent, 'index'), provider.rootId),
      {
        parse: async (path, raw, id) => parseMarkdown(path, raw, id),
        close: async () => {},
      },
      undefined,
      now,
      { ...defaultPort, ...overrides },
      withCard ? (_card, target) => target : undefined,
    );
  return {
    engine: await open(),
    vault,
    abort,
    open,
    defaultPort,
    paths,
    reader,
  };
}
