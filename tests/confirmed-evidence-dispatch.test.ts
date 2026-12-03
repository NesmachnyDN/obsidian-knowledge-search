import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderConfig } from '../plugin/src/ai/contracts';
import type { EvidenceApproval } from '../plugin/src/ai/verified-evidence';
import { configDigest } from '../plugin/src/ai/disclosure';
import { RerankRuntimeProfiles } from '../plugin/src/ai/rerank-profile';
import {
  dispatchConfirmedEvidence,
  type ConfirmedEvidenceRunners,
} from '../plugin/src/search/confirmed-evidence-dispatch';
import { hash } from '../plugin/src/standalone/contracts';
import { loopbackEvidence } from './helpers/loopback-evidence-fixture';

const scopeId = hash('confirmed-evidence-dispatch-scope');
const config: ProviderConfig = {
  state: 'configured',
  transport: 'local',
  origin: 'http://127.0.0.1:43123',
  identity: { model: 'synthetic-dispatch', revision: '1' },
  limits: {
    timeoutMs: 1000,
    maxInputBytes: 4096,
    maxCandidates: 4,
    maxOutputTokens: 128,
    maxConcurrent: 1,
  },
};
const { hits } = loopbackEvidence(scopeId, [{ text: 'dispatch evidence' }], 'dispatch-');
const preview = { config, scopeId, query: 'confirmed dispatch', hits };
const context = {
  signal: new AbortController().signal,
  deadlineUnixMs: Date.now() + 1000,
};

test('GC-01(e): confirmed dispatch preserves exact per-role grants and binding', async () => {
  const profiles = new RerankRuntimeProfiles();
  const admission = profiles.installSyntheticFixture(config, scopeId, 'confirmed-dispatch');
  const approvals: EvidenceApproval[] = [];
  const runners: ConfirmedEvidenceRunners = {
    reranking: {
      run: async (approval, _token, _context, verify, current, receivedAdmission) => {
        approvals.push(approval);
        assert.equal(receivedAdmission, admission);
        await verify(approval.candidates[0]!.hit);
        assert.equal(current(), true);
        return [];
      },
    },
    generation: {
      run: async (approval, _token, _context, verify, current) => {
        approvals.push(approval);
        await verify(approval.candidates[0]!.hit);
        assert.equal(current(), true);
        return [];
      },
    },
  };
  let verified = 0;
  const verify = async () => {
    verified++;
  };

  await dispatchConfirmedEvidence({
    role: 'reranking',
    preview,
    classification: 'synthetic',
    token: 'synthetic-token',
    context,
    deadlineUnixMs: context.deadlineUnixMs,
    verify,
    current: () => true,
    admission,
    runners,
  });
  await dispatchConfirmedEvidence({
    role: 'generation',
    preview,
    classification: 'public',
    token: 'synthetic-token',
    context,
    deadlineUnixMs: context.deadlineUnixMs,
    verify,
    current: () => true,
    runners,
  });

  assert.equal(verified, 2);
  assert.equal(approvals[0]!.grant.role, 'reranking');
  assert.equal(approvals[0]!.grant.configDigest, configDigest('reranking', config));
  assert.equal(approvals[0]!.grant.runtimeProfileBinding, admission.bindingDigest);
  assert.equal(approvals[0]!.grant.sources[0]!.classification, 'synthetic');
  assert.equal(approvals[1]!.grant.role, 'generation');
  assert.equal(approvals[1]!.grant.configDigest, configDigest('generation', config));
  assert.equal(approvals[1]!.grant.runtimeProfileBinding, undefined);
  assert.equal(approvals[1]!.grant.sources[0]!.classification, 'public');
});

test('GC-01(e): stale currentness is passed to the role runner before dispatch', async () => {
  let generationRuns = 0;
  const runners: ConfirmedEvidenceRunners = {
    reranking: { run: async () => [] },
    generation: {
      run: async (_approval, _token, _context, verify, current) => {
        generationRuns++;
        await verify(hits[0]!);
        if (!current()) throw new Error('STALE_BEFORE_DISPATCH');
        return [];
      },
    },
  };
  let verified = 0;
  await assert.rejects(
    dispatchConfirmedEvidence({
      role: 'generation',
      preview,
      classification: 'synthetic',
      token: 'synthetic-token',
      context,
      deadlineUnixMs: context.deadlineUnixMs,
      verify: async () => {
        verified++;
      },
      current: () => false,
      runners,
    }),
    { message: 'STALE_BEFORE_DISPATCH' },
  );
  assert.equal(generationRuns, 1);
  assert.equal(verified, 1);
});
