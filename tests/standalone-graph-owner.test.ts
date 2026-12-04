import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asynchronousGate, error, setup } from './helpers/standalone-fixture';

test('GC-03 graph reconfiguration retires the old lease without releasing its physical read', async () => {
  const { engine, reader, cleanup } = await setup({
    'a.md': '---\nid: A\n---\nSynthetic graph note.\n',
  });
  const read = reader.read.bind(reader);
  const gate = asynchronousGate();
  const scope = { mode: 'vault-wide' };
  const signal = new AbortController().signal;
  try {
    engine.configureGraph({ schemaVersion: 'oks-06b-mapping-v1', rules: [] });
    const first = engine.captureGraphScope(scope, signal);
    reader.read = async (path) => {
      gate.enter();
      await gate.held;
      return read(path);
    };
    const pending = assert.rejects(first.read(), error('GRAPH_SOURCE_STALE'));
    await gate.entered;
    engine.configureGraph({ schemaVersion: 'oks-06b-mapping-v1', businessIdKey: 'id', rules: [] });
    assert.equal(first.current(), false);
    const successor = engine.captureGraphScope(scope, signal);
    await assert.rejects(successor.read(), error('GRAPH_BUSY'));
    gate.release();
    reader.read = read;
    await pending;
    await engine.whenIdle();
    assert.equal(successor.current(), true);
    const projection = await successor.read();
    assert.equal(projection.nodes.length, 1);
    assert.equal(first.current(), false);
    await assert.rejects(first.read(), error('GRAPH_SOURCE_STALE'));
  } finally {
    gate.release();
    reader.read = read;
    await cleanup();
  }
});
