import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  BoundedVaultReader,
  privateIndexPath,
  type DescriptorLifecycleProof,
} from '../../plugin/src/standalone/source';
import { DurableLifecycleLedger } from '../../plugin/src/ai/lifecycle-ledger';
import type { LedgerEntry } from '../../plugin/src/ai/lifecycle-ledger-schema';

export async function withLifecycleLedgerFixture(
  action: (f: {
    root: { path: string; rootId: string };
    reader: BoundedVaultReader;
    anchor: string;
    data: string;
    open: () => Promise<DurableLifecycleLedger>;
    proof: (name?: string) => Promise<DescriptorLifecycleProof>;
    entry: (name?: string) => Promise<LedgerEntry>;
  }) => Promise<void>,
  identity = { pluginId: 'oks-ledger-test', prefix: 'oks-ledger-' },
) {
  const { pluginId, prefix } = identity;
  const base = await mkdtemp(join(tmpdir(), prefix)),
    prior = process.env.XDG_DATA_HOME;
  const path = join(base, 'vault'),
    xdg = join(base, 'xdg');
  const stores: DurableLifecycleLedger[] = [];
  try {
    await mkdir(path, { mode: 0o700 });
    await mkdir(xdg, { mode: 0o700 });
    process.env.XDG_DATA_HOME = xdg;
    await writeFile(join(path, 'a.md'), 'synthetic');
    const reader = await BoundedVaultReader.open(path, () => ['a.md']);
    const root = { path, rootId: reader.rootId },
      parent = dirname(privateIndexPath(path, root.rootId, pluginId));
    await action({
      root,
      reader,
      anchor: join(parent, 'lifecycle-authority'),
      data: join(parent, 'lifecycle-ledger'),
      open: async () => {
        const store = await DurableLifecycleLedger.open(root, pluginId);
        stores.push(store);
        return store;
      },
      proof: (name = 'a.md') => reader.readLifecycleProof(name),
      entry: async (name = 'a.md') => {
        const proof = await reader.readLifecycleProof(name);
        return {
          sourceId: name,
          state: 'verified-new',
          origin: 'native-create',
          originVersionId: proof.version.versionId,
          proof,
        };
      },
    });
  } finally {
    await Promise.all(stores.map((s) => s.close()));
    if (prior === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prior;
    await rm(base, { recursive: true, force: true });
  }
}

export const ledgerUnavailable = { code: 'LIFECYCLE_LEDGER_UNAVAILABLE' };
export function baseline(entry: LedgerEntry): LedgerEntry {
  if (!('proof' in entry)) throw Error('expected synthetic original');
  return {
    ...entry,
    state: 'existing',
    origin: 'baseline',
    originVersionId: entry.proof.version.versionId,
  };
}
export function baselineGuard(signal = new AbortController().signal) {
  return { signal, revalidate: async () => true, current: () => true };
}

export async function assertLedgerReopens(
  open: () => Promise<DurableLifecycleLedger>,
  closing: DurableLifecycleLedger,
  expected: Awaited<ReturnType<DurableLifecycleLedger['read']>>,
): Promise<void> {
  await closing.close();
  const reopened = await open();
  assert.deepEqual(await reopened.read(), expected);
}

export function booleanRevalidationGate() {
  let ready!: () => void, release!: (ok: boolean) => void;
  const entered = new Promise<void>((r) => {
    ready = r;
  });
  const suspended = new Promise<boolean>((r) => {
    release = r;
  });
  return {
    entered,
    release,
    revalidate: () => {
      ready();
      return suspended;
    },
  };
}

export function interruptLedgerSwitch(t: TestContext, switched: boolean, message: string) {
  const fs = require('node:fs') as typeof import('node:fs');
  const original = fs.renameSync;
  return t.mock.method(fs, 'renameSync', ((
    from: import('node:fs').PathLike,
    to: import('node:fs').PathLike,
  ) => {
    if (switched) original(from, to);
    throw Error(message);
  }) as typeof fs.renameSync);
}
