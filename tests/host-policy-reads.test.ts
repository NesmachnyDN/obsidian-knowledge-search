import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultEffectivePolicyConfig } from '../plugin/src/ai/effective-policy';
import { defaultMarkingRules } from '../plugin/src/ai/new-material-policy';
import { hash } from '../plugin/src/standalone/contracts';
import { parsePolicyMetadata } from '../plugin/src/standalone/markdown-parse';
import {
  previewHostEffectivePolicy,
  previewHostNewMaterial,
  verifyHostAiEvidence,
  type PolicyReadPort,
} from '../plugin/src/search/host-policy-reads';
import { defaultSettings } from '../plugin/src/search/settings';
import { loopbackEvidence } from './helpers/loopback-evidence-fixture';

test('GC-02 legacy preview denies before obtaining any host capability', async () => {
  let calls = 0;
  await assert.rejects(
    previewHostNewMaterial(defaultMarkingRules(), () => {
      calls++;
      throw new Error('unexpected host access');
    }),
    { message: 'SOURCE_REJECTED' },
  );
  assert.equal(calls, 0);
});

test('GC-02 effective preview rechecks the exact operation after the final host callback and releases it', async () => {
  const rootId = hash('policy-preview-host'),
    file = { path: 'a.md' },
    bytes = Buffer.from('# Synthetic\n');
  const adapter = { getBasePath: () => '/synthetic-vault' };
  const reader = { rootId, read: async () => bytes, matchesRootPath: () => true };
  const controller = new AbortController();
  const proof = parsePolicyMetadata(file.path, bytes, rootId, hash(bytes));
  let claims = 0,
    releases = 0,
    returned = false,
    revokeAtFinalPath = true;
  const engine = {
    previewPolicyMetadata: async (
      path: string,
      current: () => boolean,
      original?: boolean,
      signal?: AbortSignal,
    ) => {
      assert.equal(path, file.path);
      assert.equal(original, true);
      assert.equal(signal, controller.signal);
      assert.equal(current(), true);
      returned = true;
      return proof;
    },
  };
  const host: PolicyReadPort<typeof file> = {
    reader: () => reader,
    engine: () => engine,
    activeFile: () => file,
    fileAt: () => file,
    adapter: () => adapter,
    isFile: (value): value is typeof file => value === file,
    isAdapter: (value): value is typeof adapter => value === adapter,
    unloaded: () => false,
    settingsChanging: () => false,
    settings: defaultSettings,
    pathAllowed: () => {
      if (returned && revokeAtFinalPath) controller.abort();
      return true;
    },
    scopeId: () => rootId,
    sourceRevision: () => 1,
    sourceCurrent: () => true,
    beginPreview: () => {
      claims++;
      return {
        signal: controller.signal,
        current: () => !controller.signal.aborted,
        release: () => {
          releases++;
        },
      };
    },
    markingState: () => 'unresolved',
  };
  await assert.rejects(previewHostEffectivePolicy(defaultEffectivePolicyConfig(), host), {
    message: 'SOURCE_CHANGED',
  });
  assert.equal(controller.signal.aborted, true);
  assert.equal(claims, 1);
  assert.equal(releases, 1);
  // A separate admitted operation on the same host still follows the success path.
  revokeAtFinalPath = false;
  returned = false;
  const successor = new AbortController();
  const successorEngine = {
    previewPolicyMetadata: async (
      _path: string,
      current: () => boolean,
      original?: boolean,
      signal?: AbortSignal,
    ) => {
      assert.equal(signal, successor.signal);
      assert.equal(original, true);
      assert.equal(current(), true);
      return proof;
    },
  };
  const decision = await previewHostEffectivePolicy(defaultEffectivePolicyConfig(), {
    ...host,
    engine: () => successorEngine,
    beginPreview: () => {
      claims++;
      return {
        signal: successor.signal,
        current: () => !successor.signal.aborted,
        release: () => {
          releases++;
        },
      };
    },
  });
  assert.equal(decision.reason, 'default-denied');
  assert.equal(claims, 2);
  assert.equal(releases, 2);
});

test('GC-02 AI evidence rejects a same-path owner replacement after verified bytes settle', async () => {
  const rootId = hash('ai-evidence-host');
  const {
    bytes: [raw],
    hits: [hit],
  } = loopbackEvidence(rootId, [{ text: 'synthetic source evidence' }], 'fixture-');
  assert.ok(raw && hit);
  const old = { path: hit.sourceId };
  let file = old;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  const reader = {
    rootId,
    matchesRootPath: () => true,
    read: async () => {
      reads++;
      await gate;
      return raw;
    },
  };
  const host = {
    reader: () => reader,
    fileAt: () => file,
    isFile: (value: unknown): value is typeof old => value === file,
    unloaded: () => false,
    settings: defaultSettings,
    pathAllowed: () => true,
  };
  const opening = verifyHostAiEvidence(hit, host);
  assert.equal(reads, 1);
  file = { ...old };
  release();
  await assert.rejects(opening, { message: 'SOURCE_CHANGED' });
  await verifyHostAiEvidence(hit, host);
  assert.equal(reads, 2);
});
