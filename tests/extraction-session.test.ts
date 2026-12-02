import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  ExtractionSession,
  EXTRACTION_SESSION_REQUEST_LIMIT,
  EXTRACTION_SESSION_RUNTIME_MS,
} from '../plugin/src/advanced/extraction-session';
import { IngestError } from '../plugin/src/advanced/protocol';

function child() {
  const value = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
  });
  return value as unknown as ChildProcessWithoutNullStreams;
}
const code = (error: unknown) => (error as IngestError).code;
const parse = (id: string) => (frame: Buffer) => {
  const value = JSON.parse(frame.toString('utf8')) as { requestId?: unknown };
  if (value.requestId !== id) throw Error('correlation');
  return value;
};
const reply = (id: string) => Buffer.from(JSON.stringify({ requestId: id }) + '\n');

test('extraction session reuses one child for sequential correlated frames', async () => {
  const worker = child(),
    session = new ExtractionSession(worker);
  const first = session.exchange(
    Buffer.from('one\n'),
    parse('one'),
    1000,
    1024,
    new AbortController().signal,
  );
  worker.stdout.emit('data', reply('one'));
  assert.equal((await first).requestId, 'one');
  const second = session.exchange(
    Buffer.from('two\n'),
    parse('two'),
    1000,
    1024,
    new AbortController().signal,
  );
  worker.stdout.emit('data', reply('two'));
  assert.equal((await second).requestId, 'two');
  assert.equal(session.requests, 2);
});

test('extraction session retires protocol desync and rejects wrong request correlation', async () => {
  const worker = child(),
    session = new ExtractionSession(worker);
  const pending = session.exchange(
    Buffer.from('one\n'),
    parse('one'),
    1000,
    1024,
    new AbortController().signal,
  );
  worker.stdout.emit('data', reply('wrong'));
  await assert.rejects(pending, (error) => code(error) === 'ADVANCED_PROTOCOL_INVALID');
  assert.equal(session.failure?.code, 'ADVANCED_PROTOCOL_INVALID');
  assert.throws(
    () =>
      session.exchange(
        Buffer.from('two\n'),
        parse('two'),
        1000,
        1024,
        new AbortController().signal,
      ),
    (error) => code(error) === 'ADVANCED_PROTOCOL_INVALID',
  );
});

test('extraction session fails the active call on crash, timeout, and cancel', async () => {
  {
    const worker = child(),
      session = new ExtractionSession(worker);
    const pending = session.exchange(
      Buffer.from('x\n'),
      parse('x'),
      1000,
      1024,
      new AbortController().signal,
    );
    worker.emit('close', 1, null);
    await assert.rejects(pending, (error) => code(error) === 'ADVANCED_EXIT');
  }
  {
    const session = new ExtractionSession(child());
    await assert.rejects(
      session.exchange(Buffer.from('x\n'), parse('x'), 10, 1024, new AbortController().signal),
      (error) => code(error) === 'ADVANCED_TIMEOUT',
    );
  }
  {
    const controller = new AbortController(),
      session = new ExtractionSession(child());
    const pending = session.exchange(Buffer.from('x\n'), parse('x'), 1000, 1024, controller.signal);
    controller.abort();
    await assert.rejects(pending, (error) => code(error) === 'ADVANCED_CANCELLED');
  }
});

test('extraction session rolls over for bounded age and request count', async () => {
  const now = 1_000_000,
    session = new ExtractionSession(child(), now);
  assert.equal(session.canStart(120_000, now + EXTRACTION_SESSION_RUNTIME_MS - 125_001), true);
  assert.equal(session.canStart(120_000, now + EXTRACTION_SESSION_RUNTIME_MS - 125_000), false);
  Object.assign(session, { count: EXTRACTION_SESSION_REQUEST_LIMIT });
  assert.equal(session.canStart(1000, now), false);
});
