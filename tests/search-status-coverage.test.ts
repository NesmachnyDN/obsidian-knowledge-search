import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnostics, statusSnapshot } from '../plugin/src/search/status';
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
