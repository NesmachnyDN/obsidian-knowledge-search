import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../plugin/src/standalone/contracts';
import {
  constructPolicyHostState,
  policyHostSelected,
  type PolicyHostConfiguration,
  type PolicyHostRuntime,
} from '../plugin/src/ai/host-policy-input';
import { defaultEffectivePolicyConfig } from '../plugin/src/ai/effective-policy';
import type { ProviderConfig } from '../plugin/src/ai/contracts';

const configured = JSON.parse(
  '{"state":"configured","transport":"cloud","origin":"https://api.example.com","identity":{"model":"synthetic","revision":"v1"},"limits":{"timeoutMs":1000,"maxInputBytes":2048,"maxCandidates":10,"maxOutputTokens":128,"maxConcurrent":1}}',
) as ProviderConfig;
const rootId = hash('synthetic-policy-root');
const source = { sourceId: 'fixture.md', sourceSha256: hash('fixture-v1') };
const input = {
  role: 'generation' as const,
  scopeId: rootId,
  scopeSources: [source],
  sources: [],
};

function configuration(): PolicyHostConfiguration {
  return {
    preference: configured,
    markingRules: () => undefined,
    effectivePolicy: () => undefined,
  };
}
function runtime(
  pathAllowed: (path: string) => boolean,
  trustedFilesystem = true,
): PolicyHostRuntime {
  return {
    unloaded: false,
    settingsChanging: false,
    sourceRootId: rootId,
    currentScopeId: () => rootId,
    sourceAuthorityRevision: () => 7,
    trustedFilesystem: () => trustedFilesystem,
    pathAllowed,
  };
}

test('host policy input remains source-bound and cannot activate a provider', () => {
  let sourceChecks = 0;
  let providerActivations = 0;
  const state = constructPolicyHostState(
    input,
    configuration(),
    runtime((path) => {
      sourceChecks++;
      return path === source.sourceId;
    }),
  );
  assert.ok(state);
  assert.equal(sourceChecks, 1);
  assert.equal(providerActivations, 0);
  assert.equal(state.policyRevision, '7');
  assert.deepEqual(state.materials, [
    {
      lifecycle: {
        state: 'unresolved',
        sourceId: source.sourceId,
        sha256: source.sourceSha256,
        rootId,
      },
      provenance: null,
    },
  ]);

  // A later lease/source check is independently denied; no snapshot is reused.
  assert.equal(
    constructPolicyHostState(
      input,
      configuration(),
      runtime(() => false),
    ),
    null,
  );
  assert.equal(providerActivations, 0);
});

test('effective input is read-only and remains mutually exclusive with legacy marking', () => {
  const base = configuration();
  const legacy: PolicyHostConfiguration = {
    ...base,
    markingRules: () => undefined,
    effectivePolicy: () => defaultEffectivePolicyConfig(),
  };
  assert.equal(
    constructPolicyHostState(
      input,
      legacy,
      runtime(() => true, false),
    ),
    null,
  );

  const state = constructPolicyHostState(
    input,
    legacy,
    runtime(() => true),
  );
  assert.ok(state);
  assert.equal(state.mode, 'effective');
  assert.equal(state.rules, undefined);
  assert.deepEqual(state.materials, []);
  assert.deepEqual(state.effective?.origins, [null]);
  assert.equal(policyHostSelected(configured), true);
  assert.equal(policyHostSelected({ ...configured, transport: 'local' }), false);
});

test('host proof reads remain lazy and keep original source and revision order', () => {
  const events: string[] = [];
  let revision = 7;
  const bindings: PolicyHostRuntime = {
    ...runtime(() => true),
    currentScopeId() {
      events.push('scope');
      return rootId;
    },
    trustedFilesystem() {
      events.push('filesystem');
      return true;
    },
    sourceAuthorityRevision() {
      events.push('revision');
      return revision;
    },
    pathAllowed() {
      events.push('source');
      revision++;
      return true;
    },
  };
  const host = {
    ...configuration(),
    effectivePolicy() {
      events.push('effective');
      return undefined;
    },
  };
  assert.equal(
    constructPolicyHostState(
      input,
      { ...configuration(), preference: { state: 'disabled' } },
      bindings,
    ),
    null,
  );
  assert.deepEqual(events, []);
  assert.equal(constructPolicyHostState(input, host, bindings)?.policyRevision, '8');
  assert.deepEqual(events, ['scope', 'source', 'effective', 'revision']);
});
