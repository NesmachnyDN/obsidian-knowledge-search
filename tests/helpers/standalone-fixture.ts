import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { WorkerMarkdownParser } from '../../plugin/src/standalone/worker';
import { syntheticNodeWorkerPort } from './browser-worker-port';
import {
  PROTOCOL,
  StandaloneError,
  type SearchRequest,
} from '../../plugin/src/standalone/contracts';
import { BoundedVaultReader } from '../../plugin/src/standalone/source';
import { GenerationStore } from '../../plugin/src/standalone/storage';
import { StandaloneEngine } from '../../plugin/src/standalone/engine';

export function newEngine(
  reader: BoundedVaultReader,
  store: GenerationStore,
  yieldJob?: () => Promise<void>,
  now?: () => number,
): StandaloneEngine {
  return new StandaloneEngine(
    reader,
    store,
    new WorkerMarkdownParser(
      join(process.cwd(), '.test-build', 'standalone-worker.js'),
      syntheticNodeWorkerPort,
    ),
    yieldJob,
    now,
  );
}

export const FIXTURE = [
  '---',
  'id: "1"',
  'version: 1',
  'enabled: true',
  'missing: null',
  'start: 2026-11-22',
  'tags: ["1", 1, true, null]',
  '---',
  '# Проект 🚀',
  '## Архитектура',
  'REQ-BOR-21: SSD хранит объекты 14 суток.',
  'See [[boreal-cache|Cache]].',
].join('\r\n');
export const SECOND = '# Boreal cache\nREQ-BOR-22: HDD archive stores objects.\n';
export const search = (query: string, overrides: Partial<SearchRequest> = {}): SearchRequest => ({
  protocolVersion: PROTOCOL,
  requestId: 'synthetic-1',
  query,
  requestedMode: 'lexical',
  limit: 10,
  ...overrides,
});
export async function setup(
  source: Record<string, string> = { 'boreal.md': FIXTURE, 'more/note.md': SECOND },
) {
  const root = await mkdtemp(join(tmpdir(), 'oks-04a-synthetic-'));
  const paths = new Set(Object.keys(source));
  for (const [path, content] of Object.entries(source)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const reader = await BoundedVaultReader.open(root, () => [...paths]);
  const store = await GenerationStore.open(
    join(root, '.obsidian/plugins/oks-synthetic-evidence/index'),
    reader.rootId,
  );
  const engine = newEngine(reader, store);
  await engine.start();
  await engine.whenIdle();
  const cleanup = async () => {
    await engine.close();
    await rm(root, { force: true, recursive: true });
  };
  return { root, paths, reader, store, engine, cleanup };
}
export function error(code: string) {
  return (e: unknown) => e instanceof StandaloneError && e.code === code;
}

export function asynchronousGate() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { entered, held, enter: () => enter(), release: () => release() };
}

// Keep source mutation and notification together in publication scenarios.
// Waiting for physical settlement remains an explicit choice of each test.
export async function changeSource(
  root: string,
  engine: StandaloneEngine,
  path: string,
  body: string,
): Promise<void> {
  await writeFile(join(root, path), body);
  engine.changed(path);
}
export async function publishSource(
  root: string,
  engine: StandaloneEngine,
  path: string,
  body: string,
): Promise<void> {
  await changeSource(root, engine, path, body);
  await engine.whenIdle();
}
export async function readGenerationPointer(
  store: GenerationStore,
  name: 'CURRENT' | 'PREVIOUS' | 'INFLIGHT_PREVIOUS',
): Promise<string> {
  return JSON.parse(await readFile(join(store.dir, name), 'utf8')).generationId;
}
export async function loadPersistedGeneration(store: GenerationStore, reader: BoundedVaultReader) {
  return (await GenerationStore.open(store.dir, reader.rootId)).load();
}
export function delayCommit(store: GenerationStore) {
  const commit = store.commit.bind(store);
  const gate = asynchronousGate();
  store.commit = async (next, beginPublication, onPublished) => {
    gate.enter();
    await gate.held;
    return commit(next, beginPublication, onPublished);
  };
  return gate;
}

// A real filesystem rename is still executed; tests choose the failure boundary.
export function atRenameOnce(
  actual: typeof import('node:fs/promises').rename,
  target: string,
  boundary: 'before' | 'after',
  effect: (destination: string) => Promise<void> | void,
): typeof actual {
  let fired = false;
  return async (source, destination) => {
    const matches = !fired && String(destination) === target;
    if (matches && boundary === 'before') {
      fired = true;
      await effect(String(destination));
    }
    await actual(source, destination);
    if (!fired && matches && boundary === 'after') {
      fired = true;
      await effect(String(destination));
    }
  };
}
export async function assertReadyPersistedHit(
  engine: StandaloneEngine,
  store: GenerationStore,
  reader: BoundedVaultReader,
  query: string,
): Promise<void> {
  assert.equal(engine.status().status, 'ready');
  assert.equal((await engine.search(search(query))).hits.length, 1);
  assert.equal(
    (await loadPersistedGeneration(store, reader)).generation?.generationId,
    engine.status().generationId,
  );
}

export async function assertRecoveredSearch(
  engine: StandaloneEngine,
  generation: string,
  query: string,
): Promise<void> {
  await engine.start();
  assert.equal(engine.status().generationId, generation); // Authenticated rollback before repair.
  await engine.whenIdle();
  assert.equal(engine.status().status, 'ready');
  assert.equal((await engine.search(search(query))).hits.length, 1);
}
export async function publishRollbackPair(
  root: string,
  engine: StandaloneEngine,
  committed: string,
) {
  const a = engine.status().generationId!;
  await publishSource(root, engine, 'a.md', committed);
  return { a, b: engine.status().generationId! };
}
export async function corruptGenerationAndLoad(
  store: GenerationStore,
  reader: BoundedVaultReader,
  id: string,
  damage: string,
) {
  await writeFile(join(store.dir, 'gen-' + id + '.json'), damage);
  return loadPersistedGeneration(store, reader);
}
export function rejectPointerOnce(
  actual: typeof import('node:fs/promises').rename,
  store: GenerationStore,
  pointer: 'CURRENT' | 'PREVIOUS',
  message: string,
  observe: () => void,
): typeof actual {
  return atRenameOnce(actual, join(store.dir, pointer), 'before', () => {
    observe();
    throw Object.assign(new Error(message), { code: 'EACCES' });
  });
}

// Restore the process-wide filesystem test double before closing any engine.
export function restoreRename(actual: typeof import('node:fs/promises').rename): void {
  const filesystem = require('node:fs/promises') as { rename: typeof actual };
  filesystem.rename = actual;
}
export async function finishRenameTest(
  actual: typeof import('node:fs/promises').rename,
  cleanup: () => Promise<void>,
  restarted?: StandaloneEngine | null,
): Promise<void> {
  restoreRename(actual);
  await restarted?.close();
  await cleanup();
}
export async function assertCorruptGenerationRecovery(
  store: GenerationStore,
  reader: BoundedVaultReader,
  id: string,
  damage: string,
  expected: string,
  errorCode?: string,
): Promise<void> {
  const recovered = await corruptGenerationAndLoad(store, reader, id, damage);
  assert.equal(recovered.recovered, true);
  if (errorCode !== undefined) assert.equal(recovered.error, errorCode);
  assert.equal(recovered.generation?.generationId, expected);
}
export function rejectPointer(
  actual: typeof import('node:fs/promises').rename,
  store: GenerationStore,
  pointer: 'CURRENT' | 'PREVIOUS',
  message: string,
): () => boolean {
  const filesystem = require('node:fs/promises') as { rename: typeof actual };
  let injected = false;
  filesystem.rename = rejectPointerOnce(actual, store, pointer, message, () => {
    injected = true;
  });
  return () => injected;
}
