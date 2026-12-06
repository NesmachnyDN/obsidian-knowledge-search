/** Separate synthetic mutation and cancellation judgments, outside timed cold/warm runs. */
import assert from 'node:assert/strict';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StandaloneEngine } from '../../../plugin/src/standalone/engine';
import { hash, type SearchRequest } from '../../../plugin/src/standalone/contracts';
import type { TrustedVaultRoot } from '../../../plugin/src/advanced/source';
import { createAttachmentPort } from '../../../plugin/src/standalone/attachment-port';
import { ComparisonRunner, type Mode, type ProbeRuntime } from './runner';

export async function checkLifecycle(
  engine: StandaloneEngine,
  vault: string,
  paths: Set<string>,
  source: string,
  previous: SearchRequest,
): Promise<void> {
  const old = (await engine.search(previous)).hits[0]!;
  assert.ok(old);
  const updated = { ...previous, query: 'CSV-CHANGED-843' };
  const raw = 'Key,Value\nA,CSV-CHANGED-843\n';
  await writeFile(join(vault, source), raw);
  assert.equal((await engine.search(previous)).hits.length, 0);
  await assert.rejects(engine.verifyAttachmentHit(old));
  engine.changed(source);
  await engine.whenIdle();
  const hit = (await engine.search(updated)).hits[0]!;
  assert.equal(hit.sourceId, source);
  assert.equal(hit.sourceSha256, hash(raw));
  await engine.verifyAttachmentHit(hit);
  const moved = 'moved.csv';
  await rename(join(vault, source), join(vault, moved));
  paths.delete(source);
  paths.add(moved);
  engine.changed(source);
  engine.changed(moved);
  await engine.whenIdle();
  const renamed = (await engine.search(updated)).hits[0]!;
  assert.equal(renamed.sourceId, moved);
  await engine.verifyAttachmentHit(renamed);
  await unlink(join(vault, moved));
  paths.delete(moved);
  engine.changed(moved);
  await engine.whenIdle();
  assert.equal((await engine.search(updated)).hits.length, 0);
}

export async function checkCancellation(
  root: TrustedVaultRoot,
  mode: Mode,
  runtime: ProbeRuntime,
): Promise<void> {
  const path = 'cancel.csv';
  const raw = Buffer.from('Key,Value\nA,CSV-CANCEL-844\n');
  await writeFile(join(root.path, path), raw);
  const runner = new ComparisonRunner(mode, runtime);
  const port = createAttachmentPort(
    root,
    'synthetic-cancel',
    { enabled: true, entry: '', interpreter: '' },
    runtime.buildIds[mode],
    runtime.runtimeIds[mode],
    runner,
  );
  const controller = new AbortController();
  const authority = { current: () => true, allows: (source: string) => source === path };
  try {
    runner.onStarted = () => controller.abort();
    await assert.rejects(port.parse(path, raw, authority, controller.signal));
    assert.equal(runner.calls, 1);
    assert.equal(runner.replies.length, 0);
    runner.onStarted = () => {};
    const doc = await port.parse(path, raw, authority, new AbortController().signal);
    assert.equal(runner.calls, 2, 'aborted result must not be cached');
    assert.equal(doc.extractionStatus, 'ok');
    await port.verify(doc, raw, authority);
  } finally {
    await port.close();
    await unlink(join(root.path, path));
  }
}
