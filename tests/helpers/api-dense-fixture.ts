import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ApiDenseSearch,
  type ApiRetrievalInput,
  type ApiRetrievalPort,
} from '../../plugin/src/ai/dense-retrieval';
import { type DenseIndexPort } from '../../plugin/src/ai/dense-index-manager';
import { EvidenceEmbedder, type EmbeddingApproval } from '../../plugin/src/ai/embedding-evidence';
import { buildApiDenseGeneration } from '../../plugin/src/ai/dense-generation';
import { embeddingSpaceId } from '../../plugin/src/ai/embedding-space';
import { configDigest } from '../../plugin/src/ai/disclosure';
import type { EmbeddingSpace, ProviderConfig } from '../../plugin/src/ai/contracts';
import { AdvancedRetrievalStore } from '../../plugin/src/advanced/retrieval-storage';
import { trustedVaultRoot } from '../../plugin/src/advanced/source';
import { BoundedVaultReader, privateIndexPath } from '../../plugin/src/standalone/source';
import { GenerationStore } from '../../plugin/src/standalone/storage';
import { StandaloneEngine } from '../../plugin/src/standalone/engine';
import { WorkerMarkdownParser } from '../../plugin/src/standalone/worker';
import { syntheticNodeWorkerPort } from './browser-worker-port';
import {
  hash,
  PROTOCOL,
  type EvidenceHit,
  type SearchRequest,
} from '../../plugin/src/standalone/contracts';
import { verifySpan } from '../../plugin/src/search/navigation';

function fixtureConfig(port: number): ProviderConfig {
  return {
    state: 'configured',
    transport: 'local',
    origin: 'http://127.0.0.1:' + port,
    identity: { model: space.model, revision: space.revision },
    limits: {
      timeoutMs: 1500,
      maxInputBytes: 4096,
      maxCandidates: 8,
      maxOutputTokens: 32,
      maxConcurrent: 1,
    },
  };
}

function fixtureApproval(rootId: string, config: ProviderConfig) {
  return (
    purpose: 'query' | 'document',
    query: string,
    evidence: readonly EvidenceHit[],
    cfg = config,
    sp = space,
  ): EmbeddingApproval => ({
    purpose,
    config: cfg,
    space: sp,
    scopeId: rootId,
    query: { text: query, classification: 'synthetic' },
    candidates: evidence.map((hit) => ({ hit, classification: 'synthetic' })),
    grant: {
      version: 1,
      role: 'embedding',
      purpose,
      spaceId: embeddingSpaceId(cfg, sp),
      configDigest: configDigest('embedding', cfg),
      scopeId: rootId,
      expiresUnixMs: Date.now() + 10000,
      queryDigest: hash(query),
      queryClassification: 'synthetic',
      sources: evidence.map((hit) => ({
        sourceId: hit.sourceId,
        sourceSha256: hit.sourceSha256,
        excerptDigest: hash(hit.originalExcerpt),
        classification: 'synthetic',
      })),
    },
  });
}
export const space: EmbeddingSpace = {
  model: 'fixture',
  revision: 'v1',
  dimension: 3,
  normalization: 'unit-l2',
  serializationId: 'utf8-verbatim-v1',
  queryInstructionId: 'identity-v1',
  documentInstructionId: 'identity-v1',
};
export const token = 'synthetic-token';
export const context = () => ({
  signal: new AbortController().signal,
  deadlineUnixMs: Date.now() + 5000,
});
export const request = (
  query: string,
  requestedMode: 'dense' | 'hybrid',
  overrides: Partial<SearchRequest> = {},
): SearchRequest & { requestedMode: 'dense' | 'hybrid' } => ({
  ...overrides,
  protocolVersion: PROTOCOL,
  requestId: 'synthetic-d3',
  query,
  requestedMode,
  limit: overrides.limit ?? 10,
});
export type Fixture = {
  input: (
    query: string,
    mode: 'dense' | 'hybrid',
    overrides?: Partial<SearchRequest>,
  ) => ApiRetrievalInput;
  port: ApiRetrievalPort;
  service: ApiDenseSearch;
  store: AdvancedRetrievalStore;
  sibling: AdvancedRetrievalStore;
  calls: () => number;
  lexicalCalls: () => number;
  deny: () => void;
  rateLimit: () => void;
  vault: string;
  engine: StandaloneEngine;
  config: ProviderConfig;
  makeApproval: (
    purpose: 'query' | 'document',
    query: string,
    evidence: readonly EvidenceHit[],
    config?: ProviderConfig,
    space?: EmbeddingSpace,
  ) => EmbeddingApproval;
  onRequest: (hook: () => void) => void;
  wireRequests: () => readonly { bytes: number; texts: string[] }[];
};
export async function fixture(run: (f: Fixture) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'oks-d3-')),
    vault = join(dir, 'vault'),
    xdg = join(dir, 'xdg');
  const prior = process.env.XDG_DATA_HOME;
  await mkdir(vault, { mode: 0o700 });
  await mkdir(xdg, { mode: 0o700 });
  process.env.XDG_DATA_HOME = xdg;
  let calls = 0,
    lexicalCalls = 0,
    denied = false,
    rateLimited = false,
    requestHook = () => {};
  const wireRequests: { bytes: number; texts: string[] }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      calls++;
      requestHook();
      assert.equal(req.url, '/v1/embeddings');
      assert.equal(req.headers.authorization, 'Bearer ' + token);
      const payload = JSON.parse(body) as {
        model: string;
        input: string[];
        encoding_format: string;
      };
      assert.deepEqual(Object.keys(payload).sort(), ['encoding_format', 'input', 'model']);
      wireRequests.push({ bytes: Buffer.byteLength(body), texts: payload.input });
      if (rateLimited) {
        res.writeHead(429);
        res.end();
        return;
      }
      const data = payload.input.map((_, i) => ({
        object: 'embedding',
        index: i,
        embedding: payload.input.length === 1 ? [0, 1, 0] : i === 0 ? [1, 0, 0] : [0, 1, 0],
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: payload.model, data }));
    });
  });
  let engine: StandaloneEngine | undefined;
  try {
    await writeFile(join(vault, 'a.md'), '---\nversion: 1\n---\ncommon alpha storage\n');
    await writeFile(join(vault, 'b.md'), '---\nversion: 2\n---\ncommon beta archive\n');
    await new Promise<void>((r, j) => {
      server.once('error', j);
      server.listen(0, '127.0.0.1', r);
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('FIXTURE_ADDRESS');
    const config = fixtureConfig(addr.port);
    const root = await trustedVaultRoot(vault),
      reader = await BoundedVaultReader.open(vault, () => ['a.md', 'b.md']);
    assert.equal(root.id, reader.rootId);
    const ls = await GenerationStore.open(
      privateIndexPath(vault, reader.rootId, 'oks-synthetic-evidence'),
      reader.rootId,
    );
    const lexicalEngine = new StandaloneEngine(
      reader,
      ls,
      new WorkerMarkdownParser(
        join(process.cwd(), '.test-build', 'standalone-worker.js'),
        syntheticNodeWorkerPort,
      ),
    );
    engine = lexicalEngine;
    await engine.start();
    await engine.whenIdle();
    const initial = await engine.search({
      ...request('common', 'hybrid'),
      requestedMode: 'lexical',
    });
    assert.equal(initial.status, 'ok');
    assert.equal(initial.hits.length, 2);
    const hits = initial.hits,
      lexicalGenerationId = initial.indexGenerationId!;
    const approval = fixtureApproval(root.id, config);
    const current = () => lexicalEngine.status().generationId === lexicalGenerationId && !denied;
    const batch = await new EvidenceEmbedder().run(
      approval('document', 'selected corpus', hits),
      token,
      context(),
      async (hit) => {
        verifySpan(hit, await reader.read(hit.sourceId));
      },
      current,
    );
    const store = await AdvancedRetrievalStore.open(root, 'oks-synthetic-evidence');
    const generation = buildApiDenseGeneration(root.id, config, space, lexicalGenerationId, hits, [
      batch,
    ]);
    await store.publishApi(generation, async () => {}, context().signal, current);
    const sibling = await AdvancedRetrievalStore.open(root, 'oks-synthetic-evidence');
    const service = new ApiDenseSearch(store);
    const port: ApiRetrievalPort = {
      current,
      allowed: () => !denied,
      lexical: async (req) => {
        lexicalCalls++;
        return lexicalEngine.search(req);
      },
    };
    await run({
      input: (query, mode, overrides) => ({
        request: request(query, mode, overrides),
        lexicalGenerationId,
        evidence: structuredClone(hits),
        approval: approval('query', query, []),
      }),
      port,
      service,
      store,
      sibling,
      calls: () => calls,
      lexicalCalls: () => lexicalCalls,
      deny: () => {
        denied = true;
      },
      rateLimit: () => {
        rateLimited = true;
      },
      vault,
      engine: lexicalEngine,
      config,
      makeApproval: approval,
      onRequest: (hook) => {
        requestHook = hook;
      },
      wireRequests: () => wireRequests,
    });
  } finally {
    await engine?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prior === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prior;
    await rm(dir, { recursive: true, force: true });
  }
}
export const search = (f: Fixture, input: ApiRetrievalInput, port = f.port) =>
  f.service.run(input, token, context(), port);
export const ids = (r: Awaited<ReturnType<ApiDenseSearch['run']>>) =>
  r.hits.map((h) => h.evidence.sourceId);
export const indexPort = (f: Fixture): DenseIndexPort => ({
  current: f.port.current,
  allowed: f.port.allowed,
  authorize: (input) =>
    f.makeApproval('document', input.query, input.evidence, input.config, input.space),
});
