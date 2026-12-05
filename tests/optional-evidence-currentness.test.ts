import assert from 'node:assert/strict';
import test from 'node:test';
import {
  optionalEvidenceProfileCurrent,
  optionalEvidenceConfirmationCurrent,
  optionalPolicyPreparationCurrent,
} from '../plugin/src/search/optional-evidence-currentness';
import type {
  RerankPreview,
  PendingEvidencePreview,
} from '../plugin/src/search/optional-evidence-contracts';
import {
  syntheticOptionalEvidenceConfig,
  loopbackEvidence,
} from './helpers/loopback-evidence-fixture';

import { GenerationCredentialAuthority } from '../plugin/src/ai/generation-credential';
import { configDigest } from '../plugin/src/ai/disclosure';
import { GenerationTransitionOwner } from '../plugin/src/search/generation-transition-owner';
import { OptionalPolicyOperationOwner } from '../plugin/src/search/optional-policy-operation-owner';
import type { GenerationPolicyPort } from '../plugin/src/ai/generation-policy';
import { hash } from '../plugin/src/standalone/contracts';

const config = syntheticOptionalEvidenceConfig('currentness-fixture', 10000);

function preview(role: RerankPreview['role'], scopeId = 'scope'): RerankPreview {
  return {
    role,
    sequence: 1,
    revision: 1,
    expiresUnixMs: Date.now() + 10000,
    config,
    scopeId,
    query: 'evidence',
    hits: [],
  };
}

test('GC-01(e): generation currentness does not read the rerank admission port', () => {
  let reads = 0;
  assert.equal(
    optionalEvidenceProfileCurrent(preview('generation'), true, {
      rerankPort: () => {
        reads++;
        throw new Error('generation must not read rerank configuration');
      },
      admission: () => {
        throw new Error('generation must not read rerank admission');
      },
      revoke: () => {
        throw new Error('generation must not revoke rerank admission');
      },
    }),
    true,
  );
  assert.equal(reads, 0);
});

test('GC-01(e): stale rerank scope revokes before admission is read', () => {
  let revoked = 0;
  assert.equal(
    optionalEvidenceProfileCurrent(preview('reranking'), true, {
      rerankPort: () => ({
        config: () => config,
        scopeId: () => 'stale-scope',
      }),
      admission: () => {
        throw new Error('stale scope must not read an admission');
      },
      revoke: () => {
        revoked++;
      },
    }),
    false,
  );
  assert.equal(revoked, 1);
});

function confirmationFixture() {
  const scopeId = hash('currentness-scope');
  const approved = preview('generation', scopeId);
  approved.hits = loopbackEvidence(scopeId, [{ text: 'synthetic evidence' }], 'currentness-').hits;
  const authority = new GenerationCredentialAuthority();
  const transitions = new GenerationTransitionOwner();
  const viewOwner = transitions.createView(false);
  const owner = {};
  const configuration = configDigest('generation', config);
  const stamp = authority.complete(authority.begin(owner, configuration), 'synthetic-fixture');
  const credential = { owner, viewOwner, configuration, stamp };
  const pending: PendingEvidencePreview = {
    preview: approved,
    monotonicStartedMs: performance.now(),
    bootStartedSeconds: 0,
    credential,
  };
  const transition = transitions.claim(owner, 'generation', viewOwner);
  let credentialReads = 0;
  const host: Parameters<typeof optionalEvidenceConfirmationCurrent>[8] = {
    disposed: () => false,
    enabled: () => true,
    paused: () => false,
    revision: () => approved.revision,
    sharedTransition: () => false,
    profileCurrent: () => true,
    policy: () => undefined,
    policyCurrent: () => true,
    configurationCurrent: () => true,
    credentialCurrent: (binding) => {
      credentialReads++;
      return authority.current(binding.owner, binding.configuration, binding.stamp);
    },
    active: () => undefined,
    transition: () => transitions.current(),
    indexGeneration: () => approved.hits[0]?.indexGenerationId,
    responseGeneration: () => approved.hits[0]?.indexGenerationId,
  };
  const port = { config: () => config, scopeId: () => scopeId };
  return {
    approved,
    pending,
    credential,
    transition,
    transitions,
    host,
    port,
    credentialReads: () => credentialReads,
  };
}

test('GC-01(e): confirmation rechecks the exact handoff after an effectful policy callback', () => {
  const f = confirmationFixture();
  const check = () =>
    optionalEvidenceConfirmationCurrent(
      'generation',
      f.approved,
      f.pending,
      f.credential,
      f.port,
      undefined,
      f.transition,
      undefined,
      f.host,
    );
  assert.equal(check(), true);
  assert.equal(f.credentialReads(), 2);
  f.host = {
    ...f.host,
    policyCurrent: () => {
      f.transitions.cut('generation');
      f.transitions.claim({}, 'generation', f.credential.viewOwner);
      return true;
    },
  };
  assert.equal(check(), false);
  assert.equal(f.credentialReads(), 4);
  assert.notEqual(f.transitions.current(), f.transition);
});

test('GC-01(e): absent response and an engine null generation are not equivalent', () => {
  const f = confirmationFixture();
  f.approved.hits = [];
  let policyReads = 0;
  const host = {
    ...f.host,
    indexGeneration: () => null,
    responseGeneration: () => undefined,
    policy: () => {
      policyReads++;
      return undefined;
    },
  };
  assert.equal(
    optionalEvidenceConfirmationCurrent(
      'generation',
      f.approved,
      f.pending,
      undefined,
      f.port,
      undefined,
      undefined,
      undefined,
      host,
    ),
    false,
  );
  assert.equal(policyReads, 0);
});

test('GC-01(e): policy preparation denies a successor installed during configuration read', () => {
  const f = confirmationFixture();
  const preparations = new OptionalPolicyOperationOwner<PendingEvidencePreview, object>();
  const preparation = preparations.claimPreparation('generation');
  preparations.bindPreparation(preparation, f.pending);
  let pending = f.pending;
  const policy: GenerationPolicyPort = {
    current: () => true,
    evaluate: async () => {
      throw Error('not a dispatch test');
    },
  };
  const host: Parameters<typeof optionalPolicyPreparationCurrent>[6] = {
    preparation: () => preparations.currentPreparation(),
    prepared: () => pending,
    revision: f.host.revision,
    sharedTransition: f.host.sharedTransition,
    disposed: f.host.disposed,
    credentialCurrent: f.host.credentialCurrent,
    configurationCurrent: () => {
      pending = { ...f.pending };
      return true;
    },
    profileCurrent: f.host.profileCurrent,
    policy: () => policy,
  };
  assert.equal(
    optionalPolicyPreparationCurrent(
      'generation',
      preparation,
      f.pending,
      f.approved,
      policy,
      f.credential.viewOwner,
      host,
    ),
    false,
  );
  assert.notEqual(pending, f.pending);
});
