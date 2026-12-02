import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diagnostics,
  evidenceOperationSnapshot,
  statusSnapshot,
  uiSnapshot,
  type UiState,
} from '../plugin/src/search/status';
import type { AttachmentCoverage, EngineState } from '../plugin/src/standalone/engine';

const formats = ['pdf', 'docx', 'xlsx', 'pptx', 'archimate', 'csv', 'txt'] as const;

test('coverage projection keeps only admitted keys and safe nonnegative integer counts', () => {
  const malformed = {
    ok: 9,
    partial: -1,
    empty: NaN,
    failed: 1.5,
    unsupported: Number.MAX_SAFE_INTEGER + 1,
    unavailable: 'secret',
    injected: 'secret',
  };
  const coverage = {
    ...Object.fromEntries(formats.map((format) => [format, malformed])),
    ocr: 'secret',
    unexpected: malformed,
  } as unknown as AttachmentCoverage;
  const state: EngineState = {
    status: 'ready',
    generationId: null,
    sources: 1,
    records: 2,
    busy: false,
    error: null,
    maintenanceWarning: null,
    attachmentCoverage: coverage,
  };
  const expected = {
    ok: 9,
    partial: 0,
    empty: 0,
    failed: 0,
    unsupported: 0,
    unavailable: 0,
  };
  const snapshot = statusSnapshot(state, true, false, null);
  assert.deepEqual(snapshot.attachmentCoverage, {
    ...Object.fromEntries(formats.map((format) => [format, expected])),
    ocr: 'unavailable',
  });
  assert.equal(diagnostics(snapshot).includes('secret'), false);
  const missing = {
    ...coverage,
    pdf: undefined,
  } as unknown as AttachmentCoverage;
  assert.deepEqual(
    statusSnapshot({ ...state, attachmentCoverage: missing }, true, false, null).attachmentCoverage
      ?.pdf,
    { ...expected, ok: 0 },
  );
  assert.equal(
    statusSnapshot({ ...state, attachmentCoverage: undefined }, true, false, null)
      .attachmentCoverage,
    undefined,
  );
});

test('UI projection returns a defensive current copy and the fixed unavailable shape', () => {
  const state: UiState = {
    phase: 'results',
    message: 'Current result',
    response: {
      protocolVersion: 2,
      requestId: 'synthetic',
      requestedMode: 'lexical',
      executedMode: 'lexical',
      status: 'ok',
      indexGenerationId: null,
      hits: [],
      capabilityReadiness: { lexical: 'ready', dense: 'unavailable' },
      error: null,
      staleSourceCount: 0,
    },
    rerank: { phase: 'results', error: null, hits: [] },
  };
  const current = uiSnapshot(state, true);
  assert.deepEqual(current, state);
  assert.notEqual(current, state);
  assert.notEqual(current.response, state.response);
  current.message = 'changed by caller';
  assert.equal(state.message, 'Current result');
  assert.deepEqual(uiSnapshot(state, false), {
    phase: 'idle',
    message: 'Results cleared; search to verify current sources.',
    response: null,
  });
});

test('evidence metadata projection preserves terminal, pending, busy, and failure precedence', () => {
  const project = (input: Partial<Parameters<typeof evidenceOperationSnapshot>[0]>) =>
    evidenceOperationSnapshot({
      disposed: false,
      pending: false,
      retired: false,
      busy: false,
      state: undefined,
      ...input,
    });
  assert.deepEqual(project({ disposed: true, pending: true, retired: true, busy: true }), {
    phase: 'idle',
    error: null,
  });
  assert.deepEqual(project({ retired: true, state: { phase: 'results', error: null } }), {
    phase: 'failed',
    error: 'NOT_READY',
  });
  assert.deepEqual(
    project({ pending: true, busy: true, state: { phase: 'error', error: 'CANCELLED' } }),
    {
      phase: 'permission-required',
      error: null,
    },
  );
  assert.deepEqual(project({ busy: true, state: { phase: 'error', error: 'CANCELLED' } }), {
    phase: 'busy',
    error: null,
  });
  assert.deepEqual(project({ state: { phase: 'error', error: null } }), {
    phase: 'failed',
    error: 'NOT_READY',
  });
  assert.deepEqual(project({ state: { phase: 'results', error: null } }), {
    phase: 'complete',
    error: null,
  });
});
