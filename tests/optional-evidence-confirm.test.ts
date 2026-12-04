import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configDigest } from '../plugin/src/ai/disclosure';
import { GenerationCredentialAuthority } from '../plugin/src/ai/generation-credential';
import { ActiveEvidenceOperationOwner } from '../plugin/src/search/active-evidence-operation-owner';
import { GenerationTransitionOwner } from '../plugin/src/search/generation-transition-owner';
import { PreparedEvidencePreviewOwner } from '../plugin/src/search/prepared-evidence-preview-owner';
import { confirmOptionalEvidence } from '../plugin/src/search/optional-evidence-confirm';
import type {
  ActiveEvidenceOperation,
  PendingEvidencePreview,
} from '../plugin/src/search/optional-evidence-contracts';
import { hash } from '../plugin/src/standalone/contracts';
import {
  loopbackEvidence,
  syntheticOptionalEvidenceConfig,
} from './helpers/loopback-evidence-fixture';

test('GC-01: completed confirmation cannot retire a successor admitted by its publication observer', async () => {
  const scopeId = hash('confirmation-successor');
  const config = syntheticOptionalEvidenceConfig('synthetic-confirmation', 10000);
  const { hits } = loopbackEvidence(scopeId, [{ text: 'synthetic evidence' }], 'confirmation-');
  const active = new ActiveEvidenceOperationOwner<ActiveEvidenceOperation>();
  const prepared = new PreparedEvidencePreviewOwner<PendingEvidencePreview>();
  const transitions = new GenerationTransitionOwner();
  const credential = new GenerationCredentialAuthority();
  const configuration = configDigest('generation', config);
  const viewOwner = {};
  const create = (sequence: number, token: string) => {
    const owner = {};
    const stamp = credential.complete(credential.begin(owner, configuration), token);
    const preview = {
      role: 'generation' as const,
      sequence,
      revision: 1,
      expiresUnixMs: Date.now() + 10000,
      config,
      scopeId,
      query: 'evidence',
      hits,
      credentialStamp: stamp,
    };
    const pending = {
      preview,
      monotonicStartedMs: performance.now(),
      bootStartedSeconds: 0,
      credential: { owner, viewOwner, configuration, stamp },
    };
    assert.equal(prepared.claim('generation', pending), true);
    return pending;
  };
  const first = create(1, 'first-fixture');
  let phase = '';
  let successor: ReturnType<typeof create> | undefined;
  let next: Promise<void> | undefined;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  const host: Parameters<typeof confirmOptionalEvidence>[4] = {
    admit: () => {},
    prepared: () => prepared.current('generation'),
    currentPreview: () => prepared.current('generation'),
    transitions,
    consume: () => {
      prepared.retire('generation');
    },
    credential,
    port: () => ({ config: () => config, scopeId: () => scopeId, verify: async () => {} }),
    policy: () => undefined,
    active,
    current: (_approved, _pending, binding, _port, _policy, transition, operation) =>
      !!binding &&
      credential.current(binding.owner, binding.configuration, binding.stamp) &&
      (operation
        ? active.current('generation') === operation
        : transitions.current() === transition),
    rerankAdmission: () => {
      throw new Error('unexpected reranking');
    },
    admitOperation: () => {},
    publish: (state) => {
      phase = state.phase;
    },
    emit: () => {
      if (phase !== 'results' || successor) return;
      assert.equal(active.current('generation'), undefined);
      assert.equal(
        credential.current(first.credential.owner, configuration, first.credential.stamp),
        false,
      );
      successor = create(2, 'second-fixture');
      next = confirmOptionalEvidence('generation', successor.preview, 'synthetic', undefined, host);
    },
    evaluate: async () => {
      throw new Error('unexpected policy');
    },
    runners: {
      reranking: {
        run: async () => {
          throw new Error('unexpected reranking');
        },
      },
      generation: {
        run: async (_approval, token) => {
          requests.push(token);
          if (token === 'second-fixture') await held;
          return [];
        },
      },
    },
    revisionCurrent: (revision) => revision === 1,
  };
  try {
    await confirmOptionalEvidence('generation', first.preview, 'synthetic', undefined, host);
    assert.ok(successor && next);
    assert.equal(phase, 'running');
    assert.equal(active.current('generation')?.credential?.owner, successor.credential.owner);
    assert.equal(
      credential.current(successor.credential.owner, configuration, successor.credential.stamp),
      true,
    );
    assert.deepEqual(requests, ['first-fixture', 'second-fixture']);
    release();
    await next;
    assert.equal(phase, 'results');
    assert.equal(active.current('generation'), undefined);
    assert.equal(
      credential.current(successor.credential.owner, configuration, successor.credential.stamp),
      false,
    );
  } finally {
    release();
    await next;
  }
});
