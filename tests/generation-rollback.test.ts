import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticatedFallback,
  prepareRollback,
  authenticateRejectedRename,
  type GenerationPointer,
} from '../plugin/src/standalone/generation-storage-primitives';
import { StandaloneError } from '../plugin/src/standalone/shared';

type Name = 'CURRENT' | 'PREVIOUS' | 'INFLIGHT_PREVIOUS';
type Pointer = GenerationPointer<'fixture'>;
const pointer = (id: string): Pointer => ({
  schemaVersion: 'fixture',
  rootId: 'root',
  generationId: id,
  contentSha256: id,
});
const a = pointer('a'),
  b = pointer('b'),
  c = pointer('c');

function fixture() {
  const slots = new Map<Name, Pointer>([
    ['CURRENT', c],
    ['PREVIOUS', a],
    ['INFLIGHT_PREVIOUS', b],
  ]);
  const invalid = new Map<string, Error>();
  const writes: [Name, Pointer][] = [];
  const read = async (name: Name) => slots.get(name) ?? null;
  const generation = async (value: Pointer) => {
    const error = invalid.get(value.generationId);
    if (error) throw error;
    return value.generationId;
  };
  const write = async (name: Name, bytes: Buffer) => {
    const value = JSON.parse(bytes.toString('utf8')) as Pointer;
    writes.push([name, value]);
    slots.set(name, value);
  };
  return { slots, invalid, writes, read, generation, write };
}

test('rollback preparation completes the earlier interrupted publication before replacing the bridge', async () => {
  const f = fixture();
  await prepareRollback(() => c, f.read, f.generation, f.write);
  assert.deepEqual(f.writes, [
    ['PREVIOUS', b],
    ['INFLIGHT_PREVIOUS', c],
  ]);
  assert.equal(f.slots.get('CURRENT'), c);
});

test('corrupt bridge cannot overwrite an authenticated PREVIOUS; foreign authority must fail closed', async () => {
  const f = fixture();
  f.invalid.set('b', new StandaloneError('INDEX_CORRUPT'));
  assert.equal(await authenticatedFallback(c, f.read, f.generation), a);
  await prepareRollback(() => c, f.read, f.generation, f.write);
  assert.deepEqual(f.writes, [['INFLIGHT_PREVIOUS', c]]);
  f.slots.set('INFLIGHT_PREVIOUS', b);
  f.invalid.set('b', new StandaloneError('VAULT_IDENTITY_CHANGED'));
  await assert.rejects(authenticatedFallback(c, f.read, f.generation), /VAULT_IDENTITY_CHANGED/);
  await assert.rejects(
    prepareRollback(() => c, f.read, f.generation, f.write),
    /VAULT_IDENTITY_CHANGED/,
  );
  assert.equal(f.writes.length, 1);
});

test('rejected rename authenticates old CURRENT, preserves error identity and never promotes it', async () => {
  const f = fixture();
  const original = new Error('rename rejected');
  await assert.rejects(
    authenticateRejectedRename(
      original,
      b,
      () => c,
      f.read,
      f.generation,
      () => assert.fail('unexpected promotion'),
      () => assert.fail('unexpected uncertainty'),
    ),
    (error) => error === original,
  );
});

test('post-rename rejection promotes only after authenticating the rollback', async () => {
  const f = fixture();
  f.slots.set('INFLIGHT_PREVIOUS', a);
  const promoted: string[] = [];
  await authenticateRejectedRename(
    new Error('rename rejected'),
    c,
    () => a,
    f.read,
    f.generation,
    (value) => promoted.push(value),
    () => assert.fail('unexpected uncertainty'),
  );
  assert.deepEqual(promoted, ['c']);
});

test('unidentifiable or corrupt publication seals uncertainty before rejection reaches its owner', async () => {
  for (const mismatch of [true, false]) {
    const f = fixture();
    f.slots.set('INFLIGHT_PREVIOUS', mismatch ? b : a);
    if (!mismatch) f.invalid.set('a', new StandaloneError('INDEX_CORRUPT'));
    let uncertain = false;
    await assert.rejects(
      authenticateRejectedRename(
        new Error('rename rejected'),
        c,
        () => a,
        f.read,
        f.generation,
        () => assert.fail('unexpected promotion'),
        () => {
          uncertain = true;
        },
      ),
      (error: unknown) =>
        uncertain &&
        error instanceof StandaloneError &&
        error.code === 'INDEX_PUBLICATION_UNCERTAIN',
    );
  }
});
