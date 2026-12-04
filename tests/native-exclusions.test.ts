import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import {
  captureNativeExclusions,
  type NativeExclusionPlatform,
} from '../plugin/src/search/native-exclusions';
import {
  captureHardSearchScope,
  HARD_SEARCH_SCOPE_VERSION,
  liveRevocationSignal,
} from '../plugin/src/standalone/hard-search-scope';

import { asynchronousGate } from './helpers/standalone-fixture';

const supported: NativeExclusionPlatform = { version: '1.15.1', desktop: true, linux: true };
function hostFixture(raw: unknown = null) {
  let rules = raw,
    subscribers = new Set<() => void>(),
    calls: string[] = [],
    retired = 0;
  let result: (path: string) => unknown = (path) =>
    path === 'Control/one.md' || path === 'exact.md-more.md' || path.endsWith('.pdf');
  const vault = {
    getConfig: (key: string): unknown => {
      assert.equal(key, 'userIgnoreFilters');
      return rules;
    },
    on: (event: string, callback: () => void): unknown => {
      assert.equal(event, 'config-changed');
      subscribers.add(callback);
      return callback;
    },
    offref: (ref: unknown) => {
      subscribers.delete(ref as () => void);
    },
  };
  const compiled = (): object[] | null => (Array.isArray(rules) ? rules.map(() => ({})) : null);
  const metadata = {
    userIgnoreFilters: compiled(),
    isUserIgnored: (path: string): unknown => {
      calls.push(path);
      return result(path);
    },
  };
  const host = { vault, metadataCache: metadata };
  const notify = () => {
    for (const callback of [...subscribers]) callback();
  };
  return {
    host,
    vault,
    metadata,
    calls,
    notify,
    update: (next: unknown, emit = true) => {
      rules = next;
      metadata.userIgnoreFilters = compiled();
      if (emit) notify();
    },
    raw: (next: unknown) => {
      rules = next;
    },
    behavior: (next: (path: string) => unknown) => {
      result = next;
    },
    count: () => retired,
    subscriptions: () => subscribers.size,
    capture: (platform = supported, base?: ReturnType<typeof captureHardSearchScope>) =>
      captureNativeExclusions(
        host,
        platform,
        () => {
          retired++;
        },
        base,
      ),
  };
}
test('native matching is delegated; exact scope narrows rather than overrides native rules', () => {
  const f = hostFixture(['Control/', '/\\.pdf$/', 'exact.md']);
  const base = captureHardSearchScope({
    version: HARD_SEARCH_SCOPE_VERSION,
    excludedFolders: ['other'],
    excludedFiles: [],
  });
  const l = f.capture(supported, base);
  assert.equal(l.scope.hasExclusions, true);
  assert.equal(l.scope.allows('Control/one.md'), false);
  assert.equal(l.scope.allows('Control-old/visible.md'), true);
  assert.equal(l.scope.allows('exact.md-more.md'), false);
  assert.equal(l.scope.allows('doc.pdf'), false);
  assert.equal(l.scope.allows('other/visible.md'), false);
  assert.equal(l.scope.allows('../foreign.md'), false);
  assert.deepEqual(f.calls, [
    'Control/one.md',
    'Control-old/visible.md',
    'exact.md-more.md',
    'doc.pdf',
  ]);
  assert.ok(Object.isFrozen(l.scope) && Object.isFrozen(l));
  l.dispose();
  assert.equal(f.subscriptions(), 0);
  assert.equal(l.scope.current(), false);
});
test('verified native default absence and explicit empty are revocable, not unconditional allow', () => {
  for (const raw of [null, []]) {
    const f = hostFixture(raw);
    f.behavior(() => false);
    const l = f.capture();
    assert.equal(l.scope.hasExclusions, false);
    assert.equal(l.scope.current(), true);
    assert.equal(l.scope.allows('note.md'), true);
    f.update(['note.md']);
    f.update(raw);
    assert.equal(l.scope.current(), false);
    assert.equal(l.scope.allows('note.md'), false);
    assert.equal(f.count(), 1);
    const fresh = f.capture();
    assert.notEqual(fresh.scope.revision, l.scope.revision);
    assert.equal(fresh.scope.allows('note.md'), true);
    l.dispose();
    fresh.dispose();
    assert.equal(f.subscriptions(), 0);
  }
});
test('unsupported hosts and malformed or unobservable configuration fail closed', () => {
  for (const platform of [
    { ...supported, version: '1.15.2' },
    { ...supported, desktop: false },
    { ...supported, linux: false },
  ]) {
    const f = hostFixture();
    assert.throws(() => f.capture(platform), /SEARCH_SCOPE_INVALID/);
    assert.equal(f.subscriptions(), 0);
  }
  for (const raw of [
    {},
    'note.md',
    [42],
    Array(2),
    ['bad\nrule'],
    ['\ud800'],
    ['a'.repeat(1025)],
    Array(257).fill('a'),
    Array(64).fill('x'.repeat(1024)),
  ]) {
    const f = hostFixture(raw);
    assert.throws(() => f.capture(), /SEARCH_SCOPE_INVALID/);
    assert.equal(f.subscriptions(), 0);
  }
  const f = hostFixture();
  f.metadata.userIgnoreFilters = [{}];
  assert.throws(() => f.capture(), /SEARCH_SCOPE_INVALID/);
  const malformed = hostFixture(['note.md']);
  malformed.metadata.userIgnoreFilters = [];
  assert.throws(() => malformed.capture(), /SEARCH_SCOPE_INVALID/);
  const sparse = hostFixture(['note.md']);
  sparse.metadata.userIgnoreFilters = Array(1);
  assert.throws(() => sparse.capture(), /SEARCH_SCOPE_INVALID/);
  assert.equal(sparse.subscriptions(), 0);
  const unknown = hostFixture();
  unknown.raw(undefined);
  assert.throws(() => unknown.capture(), /SEARCH_SCOPE_INVALID/);
  const missing = hostFixture();
  Object.assign(missing.vault, { getConfig: undefined });
  assert.throws(() => missing.capture(), /SEARCH_SCOPE_INVALID/);
  const getter = hostFixture();
  Object.defineProperty(getter.host, 'vault', {
    get() {
      throw Error('private input');
    },
  });
  assert.throws(() => getter.capture(), { message: 'SEARCH_SCOPE_INVALID' });
  const throwing = hostFixture();
  throwing.vault.getConfig = () => {
    throw Error('private input');
  };
  assert.throws(() => throwing.capture(), { message: 'SEARCH_SCOPE_INVALID' });
  assert.equal(throwing.subscriptions(), 0);
});
test('missed native configuration change and matcher or host substitution seal earlier leases', () => {
  for (const mutate of [
    (f: ReturnType<typeof hostFixture>) => f.raw(['different.md']),
    (f: ReturnType<typeof hostFixture>) => f.update(['note.md'], false),
    (f: ReturnType<typeof hostFixture>) => {
      f.metadata.userIgnoreFilters![0] = {};
    },
    (f: ReturnType<typeof hostFixture>) => {
      f.metadata.isUserIgnored = () => false;
    },
    (f: ReturnType<typeof hostFixture>) => {
      f.host.vault = { ...f.vault };
    },
    (f: ReturnType<typeof hostFixture>) => {
      f.host.metadataCache = { ...f.metadata };
    },
    (f: ReturnType<typeof hostFixture>) => {
      f.vault.getConfig = () => ['note.md'];
    },
  ]) {
    const f = hostFixture(['note.md']);
    const l = f.capture();
    mutate(f);
    assert.equal(l.scope.current(), false);
    assert.equal(l.scope.allows('note.md'), false);
    assert.equal(f.count(), 1);
    assert.equal(f.calls.length, 0);
    l.dispose();
  }
});
test('reentrant native change, invalid matcher return and exceptions permanently deny', () => {
  for (const behavior of [
    (f: ReturnType<typeof hostFixture>) => {
      f.notify();
      return false;
    },
    () => undefined,
    () => {
      throw Error('private value');
    },
  ]) {
    const f = hostFixture(['note.md']);
    const l = f.capture();
    f.behavior(() => behavior(f));
    assert.equal(l.scope.allows('note.md'), false);
    assert.equal(l.scope.current(), false);
    assert.equal(f.count(), 1);
    l.dispose();
  }
});
test('subscription precedes capture and retirement callback sees the seal; disposal is idempotent', () => {
  const f = hostFixture();
  let callback: () => void = () => {};
  const on = f.vault.on;
  f.vault.on = (event, listener) => {
    callback = listener;
    return on(event, listener);
  };
  let l: ReturnType<typeof captureNativeExclusions>;
  const observations: boolean[] = [];
  l = captureNativeExclusions(f.host, supported, () => {
    observations.push(l.scope.current());
    throw Error('observer failure');
  });
  callback();
  callback();
  assert.deepEqual(observations, [false]);
  assert.equal(l.scope.current(), false);
  l.dispose();
  l.dispose();
  assert.equal(f.subscriptions(), 0);
  const direct = hostFixture();
  let notifications = 0;
  let d: ReturnType<typeof captureNativeExclusions>;
  d = captureNativeExclusions(direct.host, supported, () => {
    assert.equal(d.scope.current(), false);
    notifications++;
    d.dispose();
  });
  d.dispose();
  d.dispose();
  direct.notify();
  assert.equal(notifications, 1);
  assert.equal(direct.subscriptions(), 0);
  const g = hostFixture();
  const subscribe = g.vault.on;
  g.vault.on = (event, listener) => {
    const ref = subscribe(event, listener);
    listener();
    return ref;
  };
  assert.throws(() => g.capture(), /SEARCH_SCOPE_INVALID/);
  assert.equal(g.subscriptions(), 0);
});

test('revocable reader uses the native matcher even for empty configuration and preserves descriptor proofs', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-native-reader-')));
  try {
    await writeFile(join(root, 'note.md'), '# synthetic');
    await writeFile(join(root, 'other.md'), '# sibling');
    for (const raw of [null, [], ['note.md']]) {
      const f = hostFixture(raw);
      f.behavior((path) => raw !== null && raw.length > 0 && path === 'note.md');
      const l = f.capture();
      try {
        const r = await BoundedVaultReader.openWithScope(
          root,
          () => ['note.md', 'other.md'],
          l.scope,
        );
        assert.equal(r.hardSearchScope, l.scope);
        assert.deepEqual(await r.list(), raw?.length ? ['other.md'] : ['note.md', 'other.md']);
        const allowed = await r.readVerifiedOriginal('other.md');
        assert.equal(Buffer.from(allowed.bytes).toString(), '# sibling');
        assert.equal(allowed.proof.version.sourceId, 'other.md');
        assert.equal((await r.versionHints(['other.md'])).length, 1);
        if (raw?.length) {
          await assert.rejects(r.read('note.md'), /SEARCH_SCOPE_RESTRICTED/);
          await assert.rejects(r.readVersionProof('note.md'), /SEARCH_SCOPE_RESTRICTED/);
          await assert.rejects(r.readLifecycleProof('note.md'), /SEARCH_SCOPE_RESTRICTED/);
          await assert.rejects(r.versionHints(['note.md']), /SEARCH_SCOPE_RESTRICTED/);
        }
        await assert.rejects(r.completeMarkdownInventory(), /SEARCH_SCOPE_RESTRICTED/);
        f.update(['other.md']);
        f.update(raw);
        for (const operation of [
          () => r.list(),
          () => r.versionHints([]),
          () => r.read('other.md'),
          () => r.readVerifiedOriginal('other.md'),
          () => r.readVersionProof('other.md'),
          () => r.readLifecycleProof('other.md'),
          () => r.completeMarkdownInventory(),
          () => BoundedVaultReader.openWithScope(root, () => [], l.scope),
        ])
          await assert.rejects(operation(), /SEARCH_SCOPE_INVALID/);
      } finally {
        l.dispose();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('native reader never returns partial enumeration or stale asynchronous read and hint results', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-native-race-')));
  try {
    await writeFile(join(root, 'note.md'), '# synthetic');
    for (const kind of [
      'enumeration',
      'empty-enumeration',
      'matcher',
      'missed',
      'read',
      'hints',
    ] as const) {
      const f = hostFixture([]);
      f.behavior(() => false);
      const l = f.capture();
      try {
        const r = await BoundedVaultReader.openWithScope(
          root,
          () => {
            if (kind === 'enumeration' || kind === 'empty-enumeration') f.notify();
            return kind === 'empty-enumeration' ? [] : ['note.md'];
          },
          l.scope,
        );
        if (kind === 'matcher')
          f.behavior(() => {
            f.notify();
            return false;
          });
        if (kind === 'missed') f.raw(['changed.md']);
        const pending =
          kind === 'read'
            ? r.read('note.md')
            : kind === 'hints'
              ? r.versionHints(['note.md'])
              : r.list();
        if (kind === 'read' || kind === 'hints') f.notify();
        await assert.rejects(pending, /SEARCH_SCOPE_INVALID/);
        assert.equal(l.scope.current(), false);
      } finally {
        l.dispose();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Inject at the actual I/O boundary, not at a particular matcher call count.
// The original operation is still executed against a synthetic fixture.
test('revocation takes precedence over enumeration and root/hint I/O rejection', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-native-error-')));
  try {
    await writeFile(join(root, 'note.md'), '# synthetic');
    for (const kind of ['enumeration', 'open-root', 'list-root', 'hint'] as const) {
      const f = hostFixture([]);
      f.behavior(() => false);
      const l = f.capture();
      try {
        const r = await BoundedVaultReader.openWithScope(
          root,
          () => {
            if (kind === 'enumeration') {
              f.notify();
              throw Error('synthetic callback failure');
            }
            return ['note.md'];
          },
          l.scope,
        );
        const original = fs.lstat;
        if (kind !== 'enumeration')
          t.mock.method(fs, 'lstat', async (...args: unknown[]) => {
            if (String(args[0]) === (kind === 'hint' ? join(root, 'note.md') : root)) {
              f.notify();
              throw Object.assign(Error('synthetic I/O failure'), { code: 'ENOENT' });
            }
            return Reflect.apply(original, fs, args);
          });
        const pending =
          kind === 'open-root'
            ? BoundedVaultReader.openWithScope(root, () => [], l.scope)
            : kind === 'hint'
              ? r.versionHints(['note.md'])
              : r.list();
        await assert.rejects(pending, { name: 'StandaloneError', code: 'SEARCH_SCOPE_INVALID' });
        assert.equal(l.scope.current(), false);
      } finally {
        t.mock.restoreAll();
        l.dispose();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('revocation during actual descriptor I/O discards bytes and proofs and closes every handle', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-native-descriptor-')));
  try {
    await writeFile(join(root, 'note.md'), '# synthetic');
    for (const kind of [
      'open-success',
      'open-error',
      'read-success',
      'read-error',
      'cleanup-success',
      'cleanup-error',
    ] as const) {
      for (const operation of [
        'read',
        'readVersionProof',
        'readVerifiedOriginal',
        'readLifecycleProof',
      ] as const) {
        const f = hostFixture([]);
        f.behavior(() => false);
        const l = f.capture();
        let reads = 0,
          opened = 0,
          closed = 0;
        try {
          const r = await BoundedVaultReader.openWithScope(root, () => ['note.md'], l.scope);
          const original = fs.open;
          t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
            const note = String(args[0]).endsWith('/note.md');
            if (note && kind === 'open-error') {
              f.notify();
              throw Object.assign(Error('synthetic open failure'), { code: 'EIO' });
            }
            const handle = await original(...args);
            opened++;
            if (note && kind === 'open-success') f.notify();
            const close = handle.close.bind(handle);
            t.mock.method(handle, 'close', async () => {
              await close();
              closed++;
              if (note && (kind === 'cleanup-success' || kind === 'cleanup-error')) {
                f.notify();
                if (kind === 'cleanup-error') throw Error('synthetic close failure');
              }
            });
            if (note) {
              const read = handle.read.bind(handle);
              t.mock.method(handle, 'read', async (...readArgs: unknown[]) => {
                reads++;
                const observed = await Reflect.apply(read, handle, readArgs);
                if (kind === 'read-success' || kind === 'read-error') {
                  f.notify();
                  if (kind === 'read-error')
                    throw Object.assign(Error('synthetic read failure'), { code: 'EIO' });
                }
                return observed;
              });
            }
            return handle;
          });
          await assert.rejects(r[operation]('note.md'), {
            name: 'StandaloneError',
            code: 'SEARCH_SCOPE_INVALID',
          });
          assert.equal(l.scope.current(), false);
          assert.equal(reads, kind.startsWith('open') ? 0 : kind.startsWith('cleanup') ? 2 : 1);
          assert.equal(opened, kind === 'open-error' ? 1 : 2);
          assert.equal(closed, opened);
        } finally {
          t.mock.restoreAll();
          l.dispose();
        }
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('exceptional completion without revocation preserves historical errors', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-native-unscoped-error-')));
  try {
    await writeFile(join(root, 'note.md'), '# synthetic');
    const immutable = {
      version: HARD_SEARCH_SCOPE_VERSION,
      excludedFolders: [],
      excludedFiles: [],
    };
    for (const config of [undefined, immutable]) {
      const failure = Error('synthetic enumeration failure');
      const reader = await BoundedVaultReader.open(
        root,
        () => {
          throw failure;
        },
        config,
      );
      await assert.rejects(reader.list(), (error) => error === failure);
      const original = fs.lstat;
      const ioFailure = Object.assign(Error('synthetic metadata failure'), { code: 'ENOENT' });
      t.mock.method(fs, 'lstat', async (...args: unknown[]) => {
        if (String(args[0]) === join(root, 'note.md')) throw ioFailure;
        return Reflect.apply(original, fs, args);
      });
      try {
        await assert.rejects(reader.versionHints(['note.md']), (error) => error === ioFailure);
      } finally {
        t.mock.restoreAll();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('native retirement seal is the same irreversible owner state, including missed change', () => {
  const f = hostFixture();
  let observations = 0,
    liveAtRetirement: boolean | undefined;
  let lease: ReturnType<typeof captureNativeExclusions> | undefined;
  lease = captureNativeExclusions(f.host, supported, () => {
    observations++;
    liveAtRetirement = liveRevocationSignal(lease!.scope.retirementSignal);
  });
  assert.equal(liveRevocationSignal(lease.scope.retirementSignal), true);
  f.update(['note.md'], false);
  assert.equal(
    liveRevocationSignal(lease.scope.retirementSignal),
    true,
    'missed change requires native observation',
  );
  assert.equal(lease.scope.current(), false);
  assert.equal(liveRevocationSignal(lease.scope.retirementSignal), false);
  assert.equal(observations, 1);
  assert.equal(liveAtRetirement, false);
  f.update(null);
  assert.equal(lease.scope.current(), false);
  lease.dispose();
  assert.equal(observations, 1);
});

test('HS2 exact reader drain waits for a physically held descriptor read and a sibling hint after rejection', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-native-physical-')));
  try {
    await writeFile(join(root, 'note.md'), '# synthetic');
    await writeFile(join(root, 'other.md'), '# sibling');
    const f = hostFixture([]);
    f.behavior(() => false);
    const l = f.capture();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    try {
      const r = await BoundedVaultReader.openWithScope(
        root,
        () => ['note.md', 'other.md'],
        l.scope,
      );
      const original = fs.open;
      t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
        const handle = await original(...args);
        if (String(args[0]).endsWith('/note.md')) {
          const read = handle.read.bind(handle);
          t.mock.method(handle, 'read', async (...readArgs: unknown[]) => {
            const result = await Reflect.apply(read, handle, readArgs);
            entered();
            await gate;
            return result;
          });
        }
        return handle;
      });
      const pending = r.read('note.md');
      const denied = assert.rejects(pending, /SEARCH_SCOPE_INVALID/);
      await started;
      f.notify();
      let drained = false;
      const drain = r.drainRetired().then(() => {
        drained = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(drained, false);
      await assert.rejects(r.read('other.md'), /SEARCH_SCOPE_INVALID/);
      release();
      await denied;
      await drain;
      assert.equal(drained, true);
    } finally {
      release();
      t.mock.restoreAll();
      l.dispose();
    }

    const f2 = hostFixture([]);
    f2.behavior(() => false);
    const l2 = f2.capture();
    let release2!: () => void, entered2!: () => void;
    const gate2 = new Promise<void>((resolve) => {
      release2 = resolve;
    });
    const started2 = new Promise<void>((resolve) => {
      entered2 = resolve;
    });
    try {
      const r = await BoundedVaultReader.openWithScope(
        root,
        () => ['note.md', 'other.md'],
        l2.scope,
      );
      const stat = fs.lstat;
      t.mock.method(fs, 'lstat', async (...args: unknown[]) => {
        if (String(args[0]) === join(root, 'note.md'))
          throw Error('synthetic sibling hint rejection');
        if (String(args[0]) === join(root, 'other.md')) {
          entered2();
          await gate2;
        }
        return Reflect.apply(stat, fs, args);
      });
      const pending = r.versionHints(['note.md', 'other.md']);
      const denied = assert.rejects(pending, /SEARCH_SCOPE_INVALID/);
      await started2;
      f2.notify();
      let drained = false;
      const drain = r.drainRetired().then(() => {
        drained = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(drained, false);
      release2();
      await denied;
      await drain;
      assert.equal(drained, true);
    } finally {
      release2();
      t.mock.restoreAll();
      l2.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('GC-05 reader retirement waits for both metadata and verified-original operations', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oks-reader-both-')));
  const readGate = asynchronousGate(),
    hintGate = asynchronousGate();
  const f = hostFixture([]);
  f.behavior(() => false);
  const lease = f.capture();
  let deniedRead: Promise<void> | undefined, deniedHint: Promise<void> | undefined;
  try {
    await writeFile(join(root, 'note.md'), 'synthetic original');
    await writeFile(join(root, 'other.md'), 'synthetic metadata');
    const reader = await BoundedVaultReader.openWithScope(
      root,
      () => ['note.md', 'other.md'],
      lease.scope,
    );
    const openOriginal = fs.open,
      statOriginal = fs.lstat;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await openOriginal(...args);
      if (String(args[0]).endsWith('/note.md')) {
        const read = handle.read.bind(handle);
        t.mock.method(handle, 'read', async (...readArgs: unknown[]) => {
          const result = await Reflect.apply(read, handle, readArgs);
          readGate.enter();
          await readGate.held;
          return result;
        });
      }
      return handle;
    });
    t.mock.method(fs, 'lstat', async (...args: unknown[]) => {
      if (String(args[0]) === join(root, 'other.md')) {
        hintGate.enter();
        await hintGate.held;
      }
      return Reflect.apply(statOriginal, fs, args);
    });
    deniedRead = assert.rejects(reader.readVerifiedOriginal('note.md'), /SEARCH_SCOPE_INVALID/);
    deniedHint = assert.rejects(reader.versionHints(['other.md']), /SEARCH_SCOPE_INVALID/);
    await Promise.all([readGate.entered, hintGate.entered]);
    f.notify();
    let drained = false;
    const drain = reader.drainRetired().then(() => {
      drained = true;
    });
    readGate.release();
    await deniedRead;
    assert.equal(drained, false);
    await assert.rejects(reader.readVersionProof('other.md'), /SEARCH_SCOPE_INVALID/);
    hintGate.release();
    await deniedHint;
    await drain;
    assert.equal(drained, true);
    assert.equal(lease.scope.current(), false);
  } finally {
    readGate.release();
    hintGate.release();
    await Promise.allSettled([deniedRead, deniedHint]);
    t.mock.restoreAll();
    lease.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
