import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import { GenerationCredentialAuthority } from '../plugin/src/ai/generation-credential';
import { configDigest } from '../plugin/src/ai/disclosure';
import { OptionalEvidencePreviewOwner } from '../plugin/src/search/optional-evidence-preview-owner';
import { OptionalPolicyOperationOwner } from '../plugin/src/search/optional-policy-operation-owner';
import type { PendingEvidencePreview } from '../plugin/src/search/optional-evidence-contracts';
import { syntheticOptionalEvidenceConfig } from './helpers/loopback-evidence-fixture';

function fixture() {
  const credential = new GenerationCredentialAuthority();
  const preparations = new OptionalPolicyOperationOwner<PendingEvidencePreview, object>();
  const config = syntheticOptionalEvidenceConfig('preview-fixture', 10000);
  const configuration = configDigest('generation', config);
  const viewOwner = {};
  const revoked: object[] = [];
  const expired: string[] = [];
  const retired: AbortController[] = [];
  let check: () => boolean = () => true;
  const previews = new OptionalEvidencePreviewOwner({
    observeSource: () => true,
    preparation: () => preparations.currentPreparation(),
    notificationVersion: () => 0,
    profileCurrent: () => check(),
    configurationCurrent: () => true,
    credentialCurrent: (binding) =>
      credential.current(binding.owner, binding.configuration, binding.stamp),
    policyCurrent: () => true,
    disposed: () => false,
    revokeCredential: (owner) => {
      revoked.push(owner);
      credential.revoke(owner);
    },
    retirePreparation: (_role, _pending, owner) => retired.push(owner),
    publishExpired: (role) => expired.push(role),
  });
  const create = (sequence: number): PendingEvidencePreview => {
    const owner = {};
    const stamp = credential.complete(credential.begin(owner, configuration), 'preview-token');
    return {
      preview: {
        role: 'generation',
        sequence,
        revision: 1,
        expiresUnixMs: Date.now() + 10000,
        config,
        scopeId: 'fixture',
        query: 'evidence',
        hits: [],
      },
      monotonicStartedMs: performance.now(),
      bootStartedSeconds: os.uptime(),
      credential: { owner, viewOwner, configuration, stamp },
    };
  };
  return {
    previews,
    preparations,
    create,
    revoked,
    expired,
    retired,
    setCheck: (fn: () => boolean) => {
      check = fn;
    },
  };
}

test('GC-01: an invalidated read cannot expire a successor created by its callback', () => {
  const f = fixture();
  const first = f.create(1);
  f.previews.claim('generation', first);
  f.previews.schedule('generation', first, 10000);
  let successor: PendingEvidencePreview | undefined;
  f.setCheck(() => {
    assert.equal(f.previews.reading, true);
    assert.equal(f.previews.current('generation'), undefined);
    f.previews.clear('generation');
    successor = f.create(2);
    f.previews.claim('generation', successor);
    f.previews.schedule('generation', successor, 10000);
    return false;
  });
  try {
    assert.equal(f.previews.current('generation'), undefined);
    assert.equal(f.previews.reading, false);
    assert.equal(f.previews.snapshot().generation, successor);
    assert.ok(f.previews.timers().generation);
    assert.deepEqual(f.revoked, [first.credential!.owner]);
    assert.deepEqual(f.expired, []);
    f.setCheck(() => true);
    assert.equal(f.previews.isCurrent('generation', 2), true);
  } finally {
    f.previews.clear('generation');
  }
});

test('GC-01: polling unbound preparation preserves its exact slot and timer until explicit retirement', () => {
  const f = fixture();
  const pending = f.create(1);
  f.previews.claim('generation', pending);
  f.previews.schedule('generation', pending, 10000);
  const preparation = f.preparations.claimPreparation('generation');
  f.preparations.bindPreparation(preparation, pending);
  try {
    assert.equal(f.previews.current('generation'), undefined);
    assert.equal(f.previews.snapshot().generation, pending);
    assert.ok(f.previews.timers().generation);
    assert.deepEqual(f.revoked, []);
    assert.deepEqual(f.expired, []);
    assert.equal(f.previews.clear('generation', false, true), true);
    assert.deepEqual(f.retired, [preparation.abort]);
    assert.deepEqual(f.revoked, [pending.credential!.owner]);
    assert.equal(f.previews.timers().generation, undefined);
  } finally {
    f.previews.clear('generation');
    f.preparations.releasePreparation(preparation);
  }
});
