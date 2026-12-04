import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_PATH } from '../plugin/src/protocol';
import { dispatchNativeSourceChange } from '../plugin/src/search/host-source-events';

type File = { path: string };
type Port = Parameters<typeof dispatchNativeSourceChange<File>>[4];

function fixture() {
  const events: string[] = [];
  let path = 'renamed.md';
  let retired = false;
  const file = {
    get path() {
      assert.equal(retired, true, 'retire lifecycle before consulting the native path');
      return path;
    },
  };
  let effective = false,
    unloaded = false,
    ownerLabel = 'old';
  let pending: readonly (() => void)[] = [];
  const host: Port = {
    unloaded: () => unloaded,
    retireLifecycle: () => {
      events.push('retire');
      retired = true;
    },
    effectivePolicySelected: () => effective,
    layoutReady: () => true,
    isFile: (value): value is File => value === file,
    fileAt: () => file,
    tracker: {
      created: () => events.push('created'),
      renamed: (old, next) => events.push('mark:' + old + '→' + next),
      changed: () => events.push('changed'),
      invalidate: (value) => events.push('mark-invalid:' + value),
    },
    owners: () => {
      const pin = ownerLabel;
      return {
        navigator: { invalidate: () => events.push(pin + ':nav') },
        engine: { changed: (value) => events.push(pin + ':engine:' + value) },
        dense: { invalidateSources: (paths) => events.push(pin + ':dense:' + paths.join(',')) },
        ingestion: { invalidate: (value) => events.push(pin + ':ingest:' + value) },
        retrieval: { invalidate: (value) => events.push(pin + ':retrieve:' + value) },
      };
    },
    probeOwners: () => {
      const pin = ownerLabel;
      return {
        probe: { cancel: () => events.push(pin + ':probe') },
        modal: { close: () => events.push(pin + ':modal') },
      };
    },
    invalidateSource: (obligations) => {
      events.push('dispatch');
      pending = obligations;
    },
    invalidatePreview: () => events.push('preview'),
  };
  return {
    file,
    host,
    events,
    pending: () => pending,
    replace: () => {
      ownerLabel = 'new';
      path = 'replacement.md';
    },
    enableEffective: () => {
      effective = true;
    },
    unload: () => {
      unloaded = true;
    },
  };
}

test('GC-02 rename retires lifecycle before path access and pins old source/probe owners for exact replay', () => {
  const f = fixture();
  dispatchNativeSourceChange(f.file, FIXTURE_PATH, true, 'rename', f.host);
  assert.deepEqual(f.events, [
    'retire',
    'mark:' + FIXTURE_PATH + '→renamed.md',
    'dispatch',
    'preview',
  ]);
  f.replace();
  for (const obligation of f.pending()) obligation();
  assert.deepEqual(f.events.slice(4), [
    'old:nav',
    'old:engine:renamed.md',
    'old:engine:' + FIXTURE_PATH,
    'old:dense:renamed.md,' + FIXTURE_PATH,
    'old:ingest:renamed.md',
    'old:retrieve:renamed.md',
    'old:ingest:' + FIXTURE_PATH,
    'old:retrieve:' + FIXTURE_PATH,
    'old:probe',
    'old:modal',
  ]);
});

test('GC-02 effective-policy metadata event leaves legacy tracker and probe untouched', () => {
  const f = fixture();
  f.enableEffective();
  dispatchNativeSourceChange(f.file, undefined, undefined, undefined, {
    ...f.host,
    fileAt: () => assert.fail('effective policy must not consult marking file identity'),
    probeOwners: () => assert.fail('metadata must not retire probe'),
  });
  assert.deepEqual(f.events, ['retire', 'dispatch', 'preview']);
  for (const obligation of f.pending()) obligation();
  assert.deepEqual(f.events.slice(3), [
    'old:nav',
    'old:engine:renamed.md',
    'old:dense:renamed.md',
    'old:ingest:renamed.md',
    'old:retrieve:renamed.md',
  ]);
});

test('GC-02 unloaded native event does not consult the file, owners or retirement callbacks', () => {
  const f = fixture();
  f.unload();
  dispatchNativeSourceChange(f.file, FIXTURE_PATH, true, 'delete', f.host);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.pending(), []);
});
