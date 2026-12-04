import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeGeneration } from '../plugin/src/standalone/contracts';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { GenerationReconciliationState } from '../plugin/src/standalone/generation-reconciliation-state';

const rootId = 'synthetic-root';
const generation = (path: string, text: string) =>
  makeGeneration(rootId, [parseMarkdown(path, Buffer.from(text), rootId)]);

test('generation reconciliation state pins exact currentness across late publication', () => {
  const state = new GenerationReconciliationState();
  const first = generation('first.md', 'REQ-STATE-1');
  const late = generation('late.md', 'REQ-STATE-2');
  state.load(first, false);
  const captured = state.capture();
  assert.equal(state.isCurrent(captured.generation, captured.revision), true);
  state.invalidateForSourceChange();
  state.enqueue('late.md', () => true, 10);
  assert.equal(state.isCurrent(captured.generation, captured.revision), false);
  state.beginPublication();
  state.publish(late, new Set());
  state.finishPublication();
  assert.equal(state.publishing, false);
  assert.equal(state.generation, late);
  assert.equal(state.isCurrent(late, state.currentRevision), true);
});

test('cancel clears consumed work and failure uncertainty fails closed without a shadow generation', () => {
  const state = new GenerationReconciliationState();
  const current = generation('current.md', 'REQ-STATE-3');
  state.load(current, true);
  const captured = state.capture();
  state.invalidateForSourceChange();
  state.enqueue('changed.md', () => true, 10);
  const work = state.takeWork();
  assert.equal(work.full, false);
  assert.equal(state.hasPendingWork, false);
  state.cancel();
  assert.equal(state.isCurrent(captured.generation, captured.revision), false);
  state.publicationUncertain();
  assert.equal(state.generation, null);
  assert.equal(state.versionHints, null);
  assert.equal(state.recoveryNeedsPublication, true);
});

test('retired work is deterministically restored without widening to unrelated paths', () => {
  const state = new GenerationReconciliationState();
  state.load(generation('base.md', 'REQ-STATE-4'), false);
  state.invalidateForSourceChange();
  state.enqueue('changed.md', (path) => path.endsWith('.md'), 2);
  const work = state.takeWork();
  state.invalidateForSourceChange();
  state.enqueue('new.md', (path) => path.endsWith('.md'), 2);
  const beforeRequeue = state.currentRevision;
  state.requeueRetired(work, (path) => path.endsWith('.md'), 2);
  assert.equal(state.currentRevision, beforeRequeue);
  const next = state.takeWork();
  assert.deepEqual([...next.changes].sort(), ['changed.md', 'new.md']);
  assert.equal(next.full, false);
});

test('retired full work dominates newer path obligations without invalidating again', () => {
  const state = new GenerationReconciliationState();
  state.load(generation('base.md', 'REQ-STATE-6'), false);
  state.invalidateForSourceChange();
  state.enqueue(undefined, () => true, 2);
  const old = state.takeWork();
  assert.equal(old.full, true);
  state.invalidateForSourceChange();
  state.enqueue('new.md', () => true, 2);
  const captured = state.capture();
  state.requeueRetired(old, () => true, 2);
  assert.equal(state.isCurrent(captured.generation, captured.revision), true);
  const next = state.takeWork();
  assert.equal(next.full, true);
  assert.deepEqual([...next.changes], []);
});

test('deferred cancellation clears pending work without revoking a publication revision', () => {
  const state = new GenerationReconciliationState();
  const current = generation('current.md', 'REQ-STATE-5');
  state.load(current, true);
  state.invalidateForSourceChange();
  state.enqueue('changed.md', () => true, 10);
  const captured = state.capture();
  state.beginPublication();
  assert.equal(state.cancelOrDefer(), false);
  assert.equal(state.hasPendingWork, false);
  assert.equal(state.isCurrent(captured.generation, captured.revision), true);
  state.retainOutcome(current, new Set());
  assert.equal(state.recoveryNeedsPublication, true);
  state.publish(current, new Set());
  assert.equal(state.recoveryNeedsPublication, false);
});

test('attachment cancellation and release apply only to the exact run handle', () => {
  const state = new GenerationReconciliationState();
  const old = state.beginAttachmentRun(true)!;
  state.abortAttachmentRun();
  assert.equal(old.signal.aborted, true);
  state.finishAttachmentRun(old);
  const successor = state.beginAttachmentRun(true)!;
  state.finishAttachmentRun(old);
  assert.equal(successor.signal.aborted, false);
  state.abortAttachmentRun();
  assert.equal(successor.signal.aborted, true);
  state.finishAttachmentRun(successor);
  assert.equal(state.beginAttachmentRun(false), undefined);
});
