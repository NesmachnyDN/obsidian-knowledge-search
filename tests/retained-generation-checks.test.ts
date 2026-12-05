import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GenerationPolicyPort } from '../plugin/src/ai/generation-policy';
import { configDigest } from '../plugin/src/ai/disclosure';
import { hash, type SearchResponse } from '../plugin/src/standalone/contracts';
import type { ScopeSnapshot } from '../plugin/src/standalone/chat-scope';
import { GenerationCredentialAuthority } from '../plugin/src/ai/generation-credential';
import { RetainedGenerationWorkflow } from '../plugin/src/search/retained-generation-workflow';
import { RetainedGenerationChecks } from '../plugin/src/search/retained-generation-checks';
import { RetainedChatSessionStore } from '../plugin/src/search/retained-chat-session-owner';
import { RetainedGenerationLifecycle } from '../plugin/src/search/retained-generation-lifecycle';
import type { ApiResult } from '../plugin/src/search/controller-result';
import type {
  CompletedChatTurn,
  RetainedScopedTurn,
} from '../plugin/src/search/retained-chat-contracts';
import { ScopedOperationLifecycle } from '../plugin/src/search/scoped-retrieval-owner';
import { parseScopedRequest } from '../plugin/src/search/search-input';

import { loopbackConfig } from './helpers/loopback-provider-fixture';

const config = loopbackConfig(
  1,
  { model: 'synthetic', revision: 'v1' },
  {
    timeoutMs: 1000,
    maxInputBytes: 4096,
    maxCandidates: 3,
    maxOutputTokens: 32,
    maxConcurrent: 1,
  },
);
const scope: ScopeSnapshot = {
  selector: { mode: 'vault-wide' },
  rootId: hash('root'),
  generationId: hash('generation'),
  sources: [],
  coverage: { eligible: 0, excluded: 0, partial: 0, unsupported: 'unknown' },
};
const binding = JSON.stringify([configDigest('generation', config), scope.rootId]);
const revision = hash('policy');
const prior: CompletedChatTurn = {
  id: 'turn',
  question: 'fixture',
  questionDigest: hash('fixture'),
  claims: [],
  scopeDigest: hash(JSON.stringify(scope)),
  configuration: binding,
  generationId: scope.generationId,
  sourceRevision: 7,
  completedAt: 1,
  lineage: {
    version: 1,
    use: 'local-only',
    selector: scope.selector,
    policyRevision: revision,
    policyBindingDigest: null,
    payloadDigest: hash('payload'),
    sourceDigest: hash('sources'),
    questions: [],
  },
};

function historyFixture(onRevision: () => void) {
  const sessions = new RetainedChatSessionStore();
  const session = sessions.open(1, undefined)!;
  const entry = sessions.get(session)!;
  const policy: GenerationPolicyPort = {
    current: () => false,
    evaluate: async () => {
      throw Error('UNEXPECTED_DISPATCH');
    },
    historyRevision: () => {
      onRevision();
      return revision;
    },
  };
  assert.equal(
    sessions.commit(session, entry.history, [prior], policy, 1, 100, () => 1),
    true,
  );
  return { sessions, session, entry, policy };
}

function retainedOperation(retained: RetainedScopedTurn) {
  const abort = new AbortController();
  return new ScopedOperationLifecycle<ApiResult<SearchResponse>, RetainedScopedTurn>({
    abort,
    context: { signal: abort.signal, deadlineUnixMs: 1 },
    revision: 1,
    sourceRevision: 7,
    resolve: () => {},
    retained,
  });
}

test('retained checks reject replacement of the selected history policy inside its revision callback', () => {
  let replace = false;
  const { sessions, entry, policy } = historyFixture(() => {
    if (replace) selected = undefined;
  });
  let selected: GenerationPolicyPort | undefined = policy;
  const checks = new RetainedGenerationChecks({
    sessions,
    selectedPolicy: () => selected,
    sourceRevision: () => 7,
    generationPort: () => undefined,
    ownedTurn: () => undefined,
    credentialCurrent: () => false,
    clearHistory: () => {
      throw Error('UNEXPECTED_WRITE');
    },
    retire: () => {
      throw Error('UNEXPECTED_RETIRE');
    },
  });
  assert.equal(checks.historyCompatible(entry, scope, config), true);
  replace = true;
  assert.equal(checks.historyCompatible(entry, scope, config), false);
  assert.throws(() => checks.historyRevision(scope, config, policy), { message: 'CANCELLED' });
  assert.deepEqual(entry.history, [prior]);
});

test('retained currentness fails closed when policy callback replaces the exact prior history', () => {
  let replace = false;
  const { sessions, session, entry, policy } = historyFixture(() => {
    if (replace)
      assert.equal(
        sessions.commit(session, entry.history, [prior], policy, 2, 100, () => 1),
        true,
      );
  });
  const retained: RetainedScopedTurn = {
    session,
    owner: {},
    generation: new RetainedGenerationLifecycle(),
    configuration: binding,
    prior: [prior],
    check: () => {},
    lease: {
      snapshot: scope,
      current: () => true,
      verify: async () => {},
      search: async () => {
        throw Error('UNEXPECTED_SEARCH');
      },
    },
  };
  const operation = retainedOperation(retained);
  const calls: string[] = [];
  const checks = new RetainedGenerationChecks({
    sessions,
    selectedPolicy: () => policy,
    sourceRevision: () => 7,
    generationPort: () => ({
      config: () => config,
      scopeId: () => scope.rootId,
      verify: async () => {},
    }),
    ownedTurn: () => operation,
    credentialCurrent: () => true,
    clearHistory: (owner) => {
      calls.push('clear');
      sessions.clearHistory(owner);
    },
    retire: (owner, code) => {
      assert.equal(owner, operation);
      calls.push(code);
    },
  });
  const stamp = { hostId: 'fixture', epoch: 1 };
  assert.equal(checks.current(operation, retained, stamp).scopeId, scope.rootId);
  replace = true;
  assert.throws(() => checks.current(operation, retained, stamp), { message: 'CANCELLED' });
  assert.deepEqual(calls, ['clear', 'CANCELLED']);
  assert.deepEqual(entry.history, []);
});

test('scoped request validation retains lexical-only input and error precedence', () => {
  const input = { requestId: 'turn', query: 'fixture', limit: 1 };
  assert.throws(() => parseScopedRequest({}, { ...input, requestedMode: 'dense' }), {
    message: 'INVALID_REQUEST',
  });
  assert.throws(() => parseScopedRequest({}, input), { message: 'SCOPE_INVALID' });
  assert.deepEqual(parseScopedRequest(scope.selector, input), {
    selection: scope.selector,
    request: { ...input, matchMode: undefined },
  });
});

test('retained workflow clears only the exact owned turn and its credential and history', () => {
  const { sessions, session, entry, policy } = historyFixture(() => {});
  const owner = Object.freeze({});
  const credential = new GenerationCredentialAuthority();
  const stamp = credential.complete(credential.begin(owner, binding), 'synthetic-token');
  const retained: RetainedScopedTurn = {
    session,
    owner,
    generation: new RetainedGenerationLifecycle(),
    prior: [prior],
  };
  const operation = retainedOperation(retained);
  const retired: string[] = [];
  const unexpected = () => {
    throw Error('UNEXPECTED_CAPABILITY');
  };
  const workflow = new RetainedGenerationWorkflow({
    sessions,
    selectedPolicy: () => policy,
    policyGate: unexpected,
    credential: () => credential,
    generator: unexpected,
    resolver: unexpected,
    engine: unexpected,
    generationPort: unexpected,
    revision: () => 1,
    sourceRevision: () => 7,
    disposed: () => false,
    ownedTurn: (candidateSession, candidateOwner) =>
      candidateSession === session && candidateOwner === owner ? operation : undefined,
    retire: (candidate, code) => {
      assert.equal(candidate, operation);
      retired.push(code);
    },
    releaseRetired: unexpected,
    nextSequence: unexpected,
  });
  const history = entry.history;
  workflow.clearRetainedGenerationCredential({}, owner);
  workflow.clearRetainedGenerationCredential(session, {});
  assert.equal(credential.current(owner, binding, stamp), true);
  assert.equal(entry.history, history);
  assert.deepEqual(retired, []);
  workflow.clearRetainedGenerationCredential(session, owner);
  assert.equal(credential.current(owner, binding, stamp), false);
  assert.deepEqual(entry.history, []);
  assert.deepEqual(retired, ['CANCELLED']);
});
