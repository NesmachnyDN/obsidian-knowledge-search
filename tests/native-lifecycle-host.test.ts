import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import { NewMaterialTracker } from '../plugin/src/ai/new-material-tracker';
import type { NativeLifecycleOwner } from '../plugin/src/ai/native-lifecycle-owner';
import { NativeLifecycleHost } from '../plugin/src/search/native-lifecycle-host';
import { trackReloadDrain } from '../plugin/src/reload-barrier';

function held() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

type Note = { path: string };
type BindingProbe = { binding?: { owner: NativeLifecycleOwner<Note>; key: string } };
const bindingOf = (host: NativeLifecycleHost<Note>) => (host as unknown as BindingProbe).binding;

for (const mode of ['preview', 'observation'] as const) {
  test(
    'GC-02: native lifecycle host denies a retired ' +
      mode +
      ' and preserves exact physical handoff',
    { timeout: 15000 },
    async () => {
      const base = await mkdtemp(join(tmpdir(), 'oks-native-host-'));
      const root = join(base, 'vault'),
        xdg = join(base, 'xdg');
      const oldXdg = process.env.XDG_DATA_HOME;
      const entered = held(),
        gate = held(),
        successorGate = held();
      const barriers = new Map<string, Promise<void>>();
      const file = { path: 'a.md' },
        pluginId = 'oks-native-host-test';
      const key = JSON.stringify([root, pluginId]);
      let host: NativeLifecycleHost<Note> | undefined;
      let closing: ReturnType<NativeLifecycleHost<Note>['reserveClose']> | undefined;
      let work: Promise<unknown> | undefined;
      let modalCount = 0;
      const notices: string[] = [];
      try {
        await mkdir(root, { mode: 0o700 });
        await mkdir(xdg, { mode: 0o700 });
        process.env.XDG_DATA_HOME = xdg;
        await writeFile(join(root, file.path), 'synthetic original');
        const reader = await BoundedVaultReader.open(root, () => [file.path]);
        const proof = await reader.readLifecycleProof(file.path);
        const adapter = { getBasePath: () => root };
        const vault = {
          adapter,
          getAbstractFileByPath: (path: string) => (path === file.path ? file : null),
        };
        host = new NativeLifecycleHost(new NewMaterialTracker<Note>(), {
          identity: {},
          vault: () => vault,
          isAdapter: (value): value is typeof adapter => value === adapter,
          isFile: (value): value is Note => value === file,
          reader: () => reader,
          unloaded: () => false,
          layoutReady: () => true,
          settingsChanging: () => false,
          revision: () => 1,
          settings: () => ({ enabled: true }),
          pluginId: () => pluginId,
          barriers,
          russian: () => false,
          notify: (_ru, code) => {
            notices.push(code);
          },
          createModal: () => {
            modalCount++;
            return { open: () => {}, close: () => {} };
          },
        });
        // Exercise the historical adapter only in this isolated synthetic fixture.
        // Production intentionally has no start caller.
        host.start(reader, root, 1);
        const binding = bindingOf(host);
        assert.ok(binding);
        await (binding.owner as unknown as { opening: Promise<void> }).opening;
        if (mode === 'preview') {
          assert.equal(binding.owner.readiness(), 'fresh');
          const read = reader.completeMarkdownInventory.bind(reader);
          reader.completeMarkdownInventory = async (signal) => {
            entered.release();
            await gate.promise;
            return read(signal);
          };
          work = host.openInitialBaselinePreview();
        } else {
          const baseline = await binding.owner.prepareBaselinePreview();
          assert.ok(baseline.ok);
          assert.equal(
            (await binding.owner.confirmBaselinePreview(baseline.preview)).outcome,
            'admitted',
          );
          const revision = host.observer.revision(reader.rootId);
          assert.ok(revision);
          const read = reader.readLifecycleProof.bind(reader);
          reader.readLifecycleProof = async (path) => {
            entered.release();
            await gate.promise;
            return read(path);
          };
          work = host.observer.observe(
            reader.rootId,
            revision,
            [{ sourceId: file.path, expectedSha256: proof.version.sha256 }],
            new AbortController().signal,
          );
        }
        await entered.promise;
        const owner = binding.owner;
        const retire = owner.retire.bind(owner);
        owner.retire = () => {
          assert.equal(bindingOf(host!), undefined);
          assert.ok(barriers.get(key));
          retire();
        };
        closing = host.reserveClose();
        const prior = barriers.get(key);
        assert.ok(prior);
        assert.equal(host.observer.revision(reader.rootId), null);
        closing.start();
        closing.start();
        const successor = trackReloadDrain(barriers, key, successorGate.promise);
        let settled = false;
        void closing.drain.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(settled, false);
        gate.release();
        const result = await work;
        if (mode === 'observation') assert.equal(result, null);
        else assert.deepEqual(notices, ['retired']);
        assert.equal(modalCount, 0);
        await closing.drain;
        await prior;
        assert.equal(barriers.get(key), successor);
        successorGate.release();
        await successor;
        assert.equal(barriers.has(key), false);
      } finally {
        gate.release();
        successorGate.release();
        closing ??= host?.reserveClose();
        closing?.start();
        await Promise.allSettled([work, closing?.drain]);
        if (oldXdg === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = oldXdg;
        await rm(base, { recursive: true, force: true });
      }
    },
  );
}
