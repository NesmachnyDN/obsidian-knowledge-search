import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RetainedGenerationLifecycle,
  type RetainedChatGenerationPreview,
} from '../plugin/src/search/retained-generation-lifecycle';

test('GC-01: retained lifecycle consumes exact preview before reentry', () => {
  const lifecycle = new RetainedGenerationLifecycle();
  const preview = {} as RetainedChatGenerationPreview;
  const draft = {
    view: preview,
    configuration: 'binding',
    stamp: { hostId: 'host', epoch: 1 },
    labels: new Map(),
  };
  lifecycle.replaceDraft(draft);
  lifecycle.replacePreview({ view: preview, draft, historyRevision: null });
  assert.equal(lifecycle.consume({ ...preview }), undefined);
  assert.equal(lifecycle.draft, draft);
  lifecycle.invalidatePreview();
  assert.equal(lifecycle.preview, undefined);
  assert.equal(lifecycle.draft, draft);
  lifecycle.replacePreview({ view: preview, draft, historyRevision: null });
  assert.equal(lifecycle.consume(preview)?.view, preview);
  assert.equal(lifecycle.preview, undefined);
  assert.equal(lifecycle.draft, undefined);
  assert.equal(lifecycle.busy, true);
  assert.equal(lifecycle.consume(preview), undefined);
  lifecycle.finish();
  assert.equal(lifecycle.busy, false);
});
