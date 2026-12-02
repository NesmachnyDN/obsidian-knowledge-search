import { HostPlugin, TestElement, createChatFixtureServer } from './chat-host-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, rm, writeFile, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import type { DenseUiController } from '../plugin/src/ai/dense-ui-controller';
import type { ApiDenseHost } from '../plugin/src/ai/dense-host';
import type { EmbeddingSpace } from '../plugin/src/ai/contracts';
import type { IngestResponse } from '../plugin/src/advanced/protocol';
import type { ModelReply } from '../plugin/src/advanced/model-protocol';
import { join, resolve } from 'node:path';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { parsePolicyMetadata } from '../plugin/src/standalone/markdown-parse';
import { defaultEffectivePolicyConfig, type EffectivePolicyConfig, type EffectivePolicyDecision } from '../plugin/src/ai/effective-policy';
import type { GenerationPolicyHostState } from '../plugin/src/ai/generation-policy-host';
import type { ProcessingPolicyInput } from '../plugin/src/ai/generation-policy';
import { defaultMarkingRules, type NewMaterialRuleConfig, type NewMaterialDecision } from '../plugin/src/ai/new-material-policy';
import { SourceNavigator } from '../plugin/src/search/navigation';
import { uiRequest } from '../plugin/src/search/controller';
import { hash, type EvidenceHit, type SearchRequest, type SearchResponse } from '../plugin/src/standalone/contracts';
import type { EngineState } from '../plugin/src/standalone/engine';
import { defaultSettings } from '../plugin/src/search/settings';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import { DurableLifecycleLedger } from '../plugin/src/ai/lifecycle-ledger';
const TEST_PYTHON = '/usr/bin/python3.12';
// Controlled Node-only host adapter. Actual DOM/editor acceptance remains host smoke.
const Module = require('node:module') as { _load: (name: string, ...args: unknown[]) => unknown };
class FileSystemAdapter { constructor(private root: string) {} getBasePath(): string { return this.root; } }
class Empty {}
class HostItemView {
  contentEl=new TestElement();
  constructor(_leaf:unknown){}
}
const host = { apiVersion:'1.15.1', Platform:{isDesktopApp:true}, getLanguage:()=>'en', Plugin: HostPlugin, FileSystemAdapter, ItemView: HostItemView, Modal: Empty, Notice: Empty,
  PluginSettingTab: Empty, Setting: Empty, TFile: Empty, MarkdownView: Empty };
const originalLoad = Module._load;
Module._load = function(name, ...args) { return name === 'obsidian' ? host : originalLoad.call(this,name,...args); };
// Use source type only: runtime is bundled separately and imports the adapter above.
let PluginClass: typeof import('../plugin/src/main').default;
try { PluginClass = (require(join(process.cwd(), '.test-build/plugin-main.cjs')) as { default: typeof PluginClass }).default; }
finally { Module._load = originalLoad; }
class SyntheticWorker {
  static instances: SyntheticWorker[] = [];
  onmessage?: (event: { data: unknown }) => void; onerror?: () => void; onmessageerror?: () => void;
  terminated = false;
  constructor() { SyntheticWorker.instances.push(this); }
  postMessage(v: { id: number; path: string; bytes: Uint8Array; rootId: string; kind?: string }): void {
    queueMicrotask(() => { if (!this.terminated) this.onmessage?.({ data: {
      id: v.id, ...(v.kind==='policy-metadata'?{proof:parsePolicyMetadata(v.path,v.bytes,v.rootId,hash(v.bytes))}:{doc:parseMarkdown(v.path, v.bytes, v.rootId)}),
    } }); });
  }
  terminate(): void { this.terminated = true; }
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'oks-ui-lifecycle-'));
  const vault = join(root, 'vault'); const assets = join(vault,'.obsidian/plugins/oks-synthetic-evidence');
  await mkdir(assets, { recursive: true });
  await copyFile('.test-build/standalone-worker.js',join(assets,'standalone-worker.js'));
  await writeFile(join(vault,'fixture.md'),'# Synthetic\nREQ-LIFE-1: local only.\n');
  const oldXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = join(root,'data');
  const oldWorker = globalThis.Worker;
  globalThis.Worker = SyntheticWorker as unknown as typeof Worker; SyntheticWorker.instances = [];
  let layout!: () => void;
  const nativeConfig=new Set<() => void>();
  const nativeRef=new Map<object,()=>void>();
  let nativeRules:unknown=null;
  let nativeMatcher:(path:string)=>unknown=()=>false;
  const app = { version:'1.15.1',vault: { adapter: new FileSystemAdapter(vault), configDir: '.obsidian',
    getMarkdownFiles: () => [{ path: 'fixture.md' }], getConfig: (key:string) => key==='userIgnoreFilters'?nativeRules:undefined,
    on: (event:string,fn:()=>void) => { const ref={event}; if(event==='config-changed'){nativeConfig.add(fn);nativeRef.set(ref,fn);}return ref; },
    offref: (ref:object) => { const fn=nativeRef.get(ref);if(fn)nativeConfig.delete(fn);nativeRef.delete(ref); } },
    metadataCache: { userIgnoreFilters:null as unknown, isUserIgnored: (path:string) => nativeMatcher(path), on: () => ({}) },
    workspace: { on: () => ({}), onLayoutReady: (fn: () => void) => { layout = fn; }, detachLeavesOfType: () => {} } };
  const plugin = new PluginClass(app as never, { id: 'oks-synthetic-evidence' } as never);
  Object.assign(plugin, { app, manifest: { id: 'oks-synthetic-evidence' } });
  const internal = plugin as unknown as { initializeStandalone(): Promise<void>; initializing?: Promise<void>; settingsQueue: Promise<void> };
  const setNative=(rules:unknown,matcher:(path:string)=>unknown=()=>false,emit=true)=>{
    nativeRules=rules;nativeMatcher=matcher;
    app.metadataCache.userIgnoreFilters=Array.isArray(rules)?rules.map(()=>({})):null;
    if(emit)for(const notify of [...nativeConfig])notify();
  };
  return { root, vault, app, nativeConfig, setNative, plugin, internal, layout: () => layout(), cleanup: async () => {
    plugin.onunload(); await internal.initializing; await internal.settingsQueue;
    // The optional lifecycle owner drains independently of Basic. Do not
    // restore process-global XDG or remove the synthetic root before it settles.
    const lifecycleBarriers=(globalThis as unknown as Record<symbol,Map<string,Promise<void>>|undefined>)[Symbol.for('oks.policy.lifecycle-owner.close-barriers.v1')];
    await lifecycleBarriers?.get(JSON.stringify([resolve(vault),plugin.manifest.id]))?.catch(()=>{});
    if (oldXdg === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = oldXdg;
    globalThis.Worker = oldWorker;
    await rm(root, { recursive: true, force: true });
  } };
}
test('plugin waits for layout; concurrent init shares one worker; disable/re-enable/unload cleanly own workers', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); assert.equal(SyntheticWorker.instances.length,0);
    f.layout(); await Promise.all([f.internal.initializeStandalone(),f.internal.initializeStandalone()]);
    assert.notEqual(f.plugin.standalone,undefined,`startup failed: ${f.plugin.standaloneError}`);
    await f.plugin.standalone!.whenIdle(); assert.equal(f.plugin.standalone!.status().status,'ready');
    assert.equal(SyntheticWorker.instances.length,1);
    await f.plugin.updateSettings({ ...f.plugin.settings, enabled: false });
    assert.equal(SyntheticWorker.instances[0]!.terminated,true); assert.equal(f.plugin.standalone,undefined);
    assert.equal((await f.plugin.api.request({ apiVersion: 1, operation: 'search', request: {
      protocolVersion: 2, requestId: 'life', query: 'REQ-LIFE-1', requestedMode: 'lexical', limit: 1,
    } })).ok,false);
    await f.plugin.updateSettings({ ...f.plugin.settings, enabled: true }); await f.plugin.standalone!.whenIdle();
    assert.equal(SyntheticWorker.instances.length,2); assert.equal(SyntheticWorker.instances[1]!.terminated,false);
    f.plugin.onunload(); assert.equal(SyntheticWorker.instances[1]!.terminated,true);
    f.plugin.onunload(); f.layout(); assert.equal(SyntheticWorker.instances.length,2);
  } finally { await f.cleanup(); }
});
test('native config change seals the current source before physical drain and only then replaces it', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing; await f.plugin.standalone!.whenIdle();
    const old=f.plugin.standalone!;
    for(const notify of [...f.nativeConfig]) notify();
    // The callback must synchronously revoke the public source slot; the old
    // worker is physically drained before a replacement can be admitted.
    assert.equal(f.plugin.standalone,undefined);
    assert.equal(SyntheticWorker.instances[0]!.terminated,true);
    for(let i=0;i<50&&f.plugin.standalone===undefined;i++) await new Promise(resolve=>setTimeout(resolve,2));
    assert.notEqual(f.plugin.standalone,undefined);
    assert.notEqual(f.plugin.standalone,old);
    await f.plugin.standalone!.whenIdle();
    assert.equal(SyntheticWorker.instances.length,2);
  } finally { await f.cleanup(); }
});
test('unload during initial asynchronous open never starts an orphan worker', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); f.plugin.onunload(); await f.internal.initializing;
    assert.equal(SyntheticWorker.instances.length,0); assert.equal(f.plugin.standalone,undefined);
  } finally { await f.cleanup(); }
});
test('invalid versioned settings refuse indexing; explicitly saved defaults recover', async () => {
  const f = await fixture();
  try {
    Object.assign(f.plugin, { saved: { version: 99, enabled: true } });
    await f.plugin.onload(); f.layout(); await f.internal.initializeStandalone();
    assert.equal(f.plugin.settings.enabled,false); assert.equal(SyntheticWorker.instances.length,0);
    assert.equal(f.plugin.searchController.status().error,'SETTINGS_INVALID');
    assert.equal(f.plugin.standaloneError,'SETTINGS_INVALID');
    await f.plugin.updateSettings(defaultSettings()); await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.standalone!.status().status,'ready');
  } finally { await f.cleanup(); }
});
test('missing bundled worker fails closed; unload leaves no live worker', async () => {
  const f = await fixture();
  try {
    await rm(join(f.vault,'.obsidian/plugins/oks-synthetic-evidence/standalone-worker.js'));
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    assert.equal(f.plugin.standaloneError,'PARSER_ASSET_INVALID'); assert.equal(f.plugin.standalone,undefined);
    assert.equal(SyntheticWorker.instances.length,0);
  } finally { await f.cleanup(); }
});
test('unreadable settings fail closed; repeated onload does not replace the controller or worker', async () => {
  const f = await fixture();
  try {
    Object.assign(f.plugin, { loadData: async () => { throw new Error('private settings path'); } });
    await f.plugin.onload(); f.layout(); await f.internal.initializeStandalone();
    assert.equal(f.plugin.standaloneError,'SETTINGS_INVALID'); assert.equal(SyntheticWorker.instances.length,0);
    await f.plugin.updateSettings(defaultSettings()); await f.plugin.standalone!.whenIdle();
    const engine = f.plugin.standalone; await f.plugin.onload();
    assert.equal(f.plugin.standalone,engine); assert.equal(SyntheticWorker.instances.length,1);
  } finally { await f.cleanup(); }
});
test('saved paused startup reconciles only after explicit resume', async () => {
  const f = await fixture();
  try {
    Object.assign(f.plugin, { saved: { ...defaultSettings(), paused: true } });
    await f.plugin.onload(); f.layout(); await f.internal.initializing; await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.searchController.status().paused,true);
    assert.notEqual(f.plugin.standalone!.status().status,'ready');
    await f.plugin.controlSearch('resume'); await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.standalone!.status().status,'ready');
  } finally { await f.cleanup(); }
});
test('replacement plugin waits for prior writer shutdown before opening a second worker', async () => {
  const f = await fixture(); let replacement: InstanceType<typeof PluginClass> | undefined;
  let release!: () => void;
  const stopped = new Promise<void>(resolve => { release = resolve; });
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing; await f.plugin.standalone!.whenIdle();
    const original = f.plugin.standalone!; const close = original.close.bind(original);
    original.close = async () => { await close(); await stopped; };
    f.plugin.onunload(); assert.equal(SyntheticWorker.instances[0]!.terminated,true);
    replacement = new PluginClass(f.plugin.app, f.plugin.manifest);
    Object.assign(replacement, { app: f.plugin.app, manifest: f.plugin.manifest });
    await replacement.onload(); f.layout();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(SyntheticWorker.instances.length,1);
    release();
    await (replacement as unknown as { initializing: Promise<void> }).initializing;
    await replacement.standalone!.whenIdle();
    assert.equal(SyntheticWorker.instances.length,2); assert.equal(replacement.standalone!.status().status,'ready');
  } finally { release(); replacement?.onunload(); await f.cleanup(); }
});

test('derived purge cannot race the re-enabled writer; original source stays intact', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing; await f.plugin.standalone!.whenIdle();
    await f.plugin.updateSettings({ ...f.plugin.settings, enabled: false });
    const cleanup = f.plugin.purgeIndex();
    const restart = f.plugin.updateSettings({ ...f.plugin.settings, enabled: true });
    assert.ok(await cleanup >= 1);
    await restart; await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.standalone!.status().status,'ready');
    assert.equal(await readFile(join(f.vault,'fixture.md'),'utf8'), '# Synthetic\nREQ-LIFE-1: local only.\n');
  } finally { await f.cleanup(); }
});

test('B1: queued field edits cannot accidentally re-enable indexing or erase pause', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing; await f.plugin.standalone!.whenIdle();
    const original = f.plugin.saveData.bind(f.plugin);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let writes = 0;
    Object.assign(f.plugin, { saveData: async (value: unknown) => {
      if (++writes === 1) await blocked;
      await original(value);
    } });
    const disable = f.plugin.patchSettings(s => { s.enabled = false; });
    const filter = f.plugin.patchSettings(s => { s.propertiesEnabled = true; });
    const pause = f.plugin.patchSettings(s => { s.paused = true; });
    await Promise.resolve(); release();
    await Promise.all([disable, filter, pause]);
    assert.equal(f.plugin.settings.enabled, false);
    assert.equal(f.plugin.settings.propertiesEnabled, true);
    assert.equal(f.plugin.settings.paused, true);
    assert.equal(f.plugin.standalone, undefined);
    assert.equal((f.plugin as unknown as { saved: { enabled: boolean; propertiesEnabled: boolean; paused: boolean } }).saved.enabled, false);
  } finally { await f.cleanup(); }
});

test('B2: cold-disabled reload can purge only derived index without starting a worker', async () => {
  const f = await fixture(); let replacement: InstanceType<typeof PluginClass> | undefined;
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing; await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s => { s.enabled = false; });
    f.plugin.onunload();
    const app = f.plugin.app;
    replacement = new PluginClass(app as never, { id: 'oks-synthetic-evidence' } as never);
    const saved = (f.plugin as unknown as { saved: unknown }).saved;
    Object.assign(replacement, { app, manifest: { id: 'oks-synthetic-evidence' }, saved });
    await replacement.onload(); f.layout();
    assert.equal(replacement.standalone, undefined);
    assert.equal((replacement as unknown as { rootId?: string }).rootId, undefined);
    const count = await replacement.purgeIndex();
    assert.ok(count >= 1);
    assert.equal(await readFile(join(f.vault,'fixture.md'),'utf8'), '# Synthetic\nREQ-LIFE-1: local only.\n');
    await replacement.patchSettings(s => { s.enabled = true; });
    await replacement.standalone!.whenIdle();
    assert.equal(replacement.standalone!.status().status,'ready');
  } finally { replacement?.onunload(); await f.cleanup(); }
});

test('05B advanced health is opt-in, survives Standalone indexing and revokes child on disable', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.advancedHealth.snapshot().status,'disabled');
    assert.equal(f.plugin.advancedHealth.pid,undefined);
    await f.plugin.patchSettings(s => {s.advanced={enabled:true, profile:'local-stdio',
      interpreter:TEST_PYTHON, entry:join(process.cwd(),'engine/persistent.py')};});
    assert.equal(f.plugin.advancedHealth.snapshot().status,'ready');
    assert.equal(f.plugin.searchController.status().capabilityReadiness.dense,'unavailable');
    const pid=f.plugin.advancedHealth.pid!;
    process.kill(pid,0);
    assert.equal(f.plugin.standalone!.status().status,'ready');
    await f.plugin.patchSettings(s => {s.advanced.enabled=false;});
    assert.equal(f.plugin.advancedHealth.snapshot().status,'disabled');
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    assert.equal(f.plugin.standalone!.status().status,'ready');
  } finally { await f.cleanup(); }
});
test('05B advanced reload barrier waits for prior subprocess stop with explicit saved opt-in',async()=>{
  const f=await fixture();
  let replacement: InstanceType<typeof PluginClass>|undefined;
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;
    await f.plugin.patchSettings(s=>{s.advanced={enabled:true,profile:'local-stdio',
      interpreter:TEST_PYTHON,entry:join(process.cwd(),'engine/persistent.py')};});
    const first=f.plugin.advancedHealth.pid!;
    assert.ok(first);process.kill(first,0);
    const saved=(f.plugin as unknown as {saved:unknown}).saved;
    f.plugin.onunload();
    replacement=new PluginClass(f.plugin.app,f.plugin.manifest);
    Object.assign(replacement,{app:f.plugin.app,manifest:f.plugin.manifest,saved});
    await replacement.onload();f.layout();
    await (replacement as unknown as {advancedStartup:Promise<void>}).advancedStartup;
    assert.equal(replacement.advancedHealth.snapshot().status,'ready');
    assert.throws(()=>process.kill(first,0),{code:'ESRCH'});
    const second=replacement.advancedHealth.pid!;
    assert.ok(second && second!==first);
    replacement.onunload();
  } finally { replacement?.onunload();await f.cleanup(); }
});


test('05B B2: overlapping recheck/disable/unload and replacement reload never overlap Advanced workers', async () => {
  const f = await fixture();
  let replacement: InstanceType<typeof PluginClass> | undefined;
  const raceRoot = await mkdtemp(resolve('.test-build/advanced-plugin-race-'));
  const entry = join(raceRoot, 'health-race.py');
  const registry = join(raceRoot, 'advanced-pids.log');
  await writeFile(entry, [
    'import sys,json,os,time,signal',
    'signal.signal(signal.SIGTERM,signal.SIG_IGN)',
    'with open(' + JSON.stringify(registry) + ",'a') as f:f.write(str(os.getpid())+'\\n')",
    'r=json.loads(sys.stdin.readline())',
    'sys.stdout.write(json.dumps(dict(version=2,id=r["id"],ok=True),separators=(",",":"))+"\\n")',
    'sys.stdout.flush()',
    'time.sleep(30)',
  ].join('\n') + '\n');
  const cfg = { enabled:true, profile:'local-stdio' as const, interpreter:TEST_PYTHON, entry };
  const isAlive = async (pid: number): Promise<boolean> => {
    try {
      const stat = await readFile('/proc/' + pid + '/stat','utf8');
      return !['Z','X'].includes(stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/)[0]!);
    } catch (error) {
      if (['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
      throw error;
    }
  };
  let watching = true, maxAlive = 0;
  let monitor = Promise.resolve();
  try {
    await f.plugin.onload(); f.layout();
    await (f.internal as unknown as { initializing?: Promise<void> }).initializing;
    await f.plugin.patchSettings(s => { s.advanced = cfg; });
    assert.equal(f.plugin.advancedHealth.snapshot().status,'ready');
    const initial = f.plugin.advancedHealth.pid!;
    const savedOptIn = { ...f.plugin.settings };
    monitor = (async () => {
      while (watching) {
        const list = (await readFile(registry,'utf8')).trim().split('\n').map(Number);
        maxAlive = Math.max(maxAlive, (await Promise.all(list.map(isAlive))).filter(Boolean).length);
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    })();
    const rechecks = [f.plugin.checkAdvancedHealth(),f.plugin.checkAdvancedHealth(),
      f.plugin.checkAdvancedHealth()];
    const disable = f.plugin.patchSettings(s => { s.advanced.enabled = false; });
    f.plugin.onunload();
    replacement = new PluginClass(f.plugin.app, f.plugin.manifest);
    Object.assign(replacement,{app:f.plugin.app,manifest:f.plugin.manifest,saved:savedOptIn});
    await replacement.onload();
    f.layout();
    await Promise.allSettled([...rechecks,disable]);
    await (replacement as unknown as {advancedStartup?:Promise<void>}).advancedStartup;
    assert.equal(replacement.advancedHealth.snapshot().status,'ready',
      JSON.stringify(replacement.advancedHealth.snapshot()));
    assert.equal(await isAlive(initial),false);
    assert.ok(replacement.advancedHealth.pid && replacement.advancedHealth.pid !== initial);
    assert.equal(replacement.standalone!.status().status,'ready',
      JSON.stringify({engine:replacement.standalone!.status(),startup:replacement.standaloneError}));
    replacement.onunload();
    await replacement.advancedHealth.stop();
    await f.plugin.advancedHealth.stop();
    const list = (await readFile(registry,'utf8')).trim().split('\n').map(Number);
    for (const pid of list) assert.equal(await isAlive(pid),false,'reload survivor: ' + pid);
    assert.ok(maxAlive <= 1,'overlapping advanced workers: ' + maxAlive);
  } finally {
    watching = false;
    await monitor;
    replacement?.onunload();
    await replacement?.advancedHealth.stop();
    await f.plugin.advancedHealth.stop();
    await f.cleanup();
    await rm(raceRoot, { recursive:true, force:true });
  }
});


test('05B B2: failed process-group termination blocks reload and health recheck across instances', async () => {
  const f = await fixture();
  let replacement: InstanceType<typeof PluginClass> | undefined;
  const originalKill = process.kill.bind(process);
  let previousPid = 0;
  try {
    await f.plugin.onload(); f.layout();
    await f.plugin.patchSettings(s => {s.advanced={enabled:true,profile:'local-stdio',
      interpreter:TEST_PYTHON,entry:join(process.cwd(),'engine/persistent.py')};});
    assert.equal(f.plugin.advancedHealth.snapshot().status,'ready');
    previousPid = f.plugin.advancedHealth.pid!;
    const saved = structuredClone(f.plugin.settings);
    // Deny the exact group signal only, as if cleanup lost permissions. Do not
    // let this synthetic failure affect any other process or the real host.
    process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
      if (pid === -previousPid && signal === 'SIGTERM')
        throw Object.assign(new Error('injected signal refusal'),{code:'EPERM'});
      return originalKill(pid,signal);
    }) as typeof process.kill;
    f.plugin.onunload();
    replacement = new PluginClass(f.plugin.app,f.plugin.manifest);
    Object.assign(replacement,{app:f.plugin.app,manifest:f.plugin.manifest,saved});
    await replacement.onload(); f.layout();
    await (replacement as unknown as {advancedStartup?:Promise<void>}).advancedStartup;
    assert.equal(replacement.advancedHealth.snapshot().status,'failed');
    assert.equal(replacement.advancedHealth.snapshot().error,'ADVANCED_UNAVAILABLE');
    assert.equal(replacement.advancedHealth.pid,undefined);
    await replacement.checkAdvancedHealth();
    assert.equal(replacement.advancedHealth.pid,undefined);
    originalKill(previousPid,0); // predecessor is deliberately still alive
  } finally {
    process.kill = originalKill as typeof process.kill;
    await f.plugin.advancedHealth.stop();
    replacement?.onunload();
    await replacement?.advancedHealth.stop();
    await f.cleanup();
  }
  assert.throws(() => originalKill(previousPid,0),{code:'ESRCH'});
});

type DenseLifecyclePort = {
  active?: Promise<unknown>;
  close(): Promise<void>;
  port: { admitStorage(): Promise<void> };
};
const denseLifecycle = (plugin: InstanceType<typeof PluginClass>) =>
  (plugin as unknown as { denseHost?: DenseLifecyclePort }).denseHost;
function deferredDrain() {
  let release!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolve, fail) => { release = resolve; reject = fail; });
  return { promise, release, reject };
}
function replacementPlugin(f: Awaited<ReturnType<typeof fixture>>) {
  const p = new PluginClass(f.plugin.app, f.plugin.manifest);
  Object.assign(p, { app: f.plugin.app, manifest: f.plugin.manifest,
    saved: structuredClone((f.plugin as unknown as { saved: unknown }).saved) });
  return p;
}
const legacyQuery = { query: 'synthetic', requestedMode: 'lexical' as const, limit: 1 };
const enableLegacy = (s: ReturnType<typeof defaultSettings>) => {
  s.ingestion = { ...s.ingestion, enabled: true, interpreter: '/synthetic/python',
    entry: '/synthetic/advanced_ingest.py', tokenizerSnapshot: '/synthetic/tokenizer' };
};

test('D6 B-LIFECYCLE-01: detached dense drain survives ingestion toggle and reload; legacy admission waits', async () => {
  const f = await fixture();
  const drain = deferredDrain(), entered = deferredDrain();
  let replacement: InstanceType<typeof PluginClass> | undefined;
  let toggle: Promise<void> | undefined, search: Promise<unknown> | undefined;
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    await f.plugin.standalone!.whenIdle();
    const dense = denseLifecycle(f.plugin)!;
    assert.ok(dense);
    // Hold the actual host close at its active-job drain, simulating a writer
    // still completing asynchronous publication/cleanup after cancellation.
    dense.active = drain.promise;
    const close = dense.close.bind(dense);
    dense.close = () => { entered.release(); return close(); };
    toggle = f.plugin.patchSettings(enableLegacy);
    await entered.promise;
    assert.equal(denseLifecycle(f.plugin), undefined);
    f.plugin.onunload();
    replacement = replacementPlugin(f);
    await replacement.onload(); f.layout();
    assert.equal(replacement.settings.ingestion.enabled, true);
    let calls = 0;
    // Observe actual production searchAdvanced admission at the manager boundary;
    // no model, subprocess, or provider is needed.
    replacement.advancedRetrieval.search = async () => {
      ++calls; throw new Error('synthetic admission reached');
    };
    search = replacement.searchAdvanced(legacyQuery);
    const outcome = assert.rejects(search, /MODEL_UNAVAILABLE/);
    await (replacement as unknown as { initializing: Promise<void> }).initializing;
    await replacement.standalone!.whenIdle();
    assert.equal(replacement.standalone!.status().status, 'ready');
    assert.equal(calls, 0, 'legacy manager reached before prior dense writer drained');
    drain.release();
    await toggle; await outcome;
    assert.equal(calls, 0, "scope-denied legacy route remains closed after drain");
  } finally {
    drain.release(); await toggle?.catch(() => {}); await search?.catch(() => {});
    replacement?.onunload(); await f.cleanup();
  }
});

test('D6 B-LIFECYCLE-01: reverse transition and reload wait for legacy drain without blocking lexical', async () => {
  const f = await fixture();
  const drain = deferredDrain(), entered = deferredDrain();
  let replacement: InstanceType<typeof PluginClass> | undefined;
  let toggle: Promise<void> | undefined, admission: Promise<void> | undefined;
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    await f.plugin.patchSettings(enableLegacy);
    assert.equal(denseLifecycle(f.plugin), undefined);
    const stop = f.plugin.advancedRetrieval.stop.bind(f.plugin.advancedRetrieval);
    f.plugin.advancedRetrieval.stop = async () => { entered.release(); await drain.promise; await stop(); };
    toggle = f.plugin.patchSettings(s => { s.ingestion.enabled = false; });
    await entered.promise;
    f.plugin.onunload();
    replacement = replacementPlugin(f);
    await replacement.onload(); f.layout();
    await (replacement as unknown as { initializing: Promise<void> }).initializing;
    await replacement.standalone!.whenIdle();
    assert.equal(replacement.standalone!.status().status, 'ready');
    const dense = denseLifecycle(replacement)!;
    assert.ok(dense);
    let admitted = false;
    admission = dense.port.admitStorage().then(() => { admitted = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(admitted, false);
    drain.release(); await toggle; await admission;
    assert.equal(admitted, true);
  } finally {
    drain.release(); await toggle?.catch(() => {}); await admission?.catch(() => {});
    replacement?.onunload(); await f.cleanup();
  }
});

test('D6 B-LIFECYCLE-01: failed prior storage drain denies replacement while lexical remains ready', async () => {
  const f = await fixture();
  let replacement: InstanceType<typeof PluginClass> | undefined;
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    const dense = denseLifecycle(f.plugin)!;
    const close = dense.close.bind(dense);
    dense.close = async () => { await close(); throw new Error('synthetic failed drain'); };
    await assert.rejects(f.plugin.patchSettings(enableLegacy), /synthetic failed drain/);
    f.plugin.onunload();
    replacement = replacementPlugin(f);
    await replacement.onload(); f.layout();
    await (replacement as unknown as { initializing: Promise<void> }).initializing;
    await replacement.standalone!.whenIdle();
    assert.equal(replacement.standalone!.status().status, 'ready');
    let calls = 0;
    replacement.advancedRetrieval.search = async () => { ++calls; throw new Error('unexpected admission'); };
    await assert.rejects(replacement.searchAdvanced(legacyQuery), /MODEL_UNAVAILABLE/);
    assert.equal(calls, 0);
  } finally { replacement?.onunload(); await f.cleanup(); }
});


test('D6 B-LIFECYCLE-02: same host transfers CURRENT ownership, handles events and denies legacy rebuild under native scope', async () => {
  const f = await fixture();
  const files = new Map([['fixture.md', Object.assign(new Empty(), {path:'fixture.md'})]]);
  const events = new Map<string, (file: {path:string}, oldPath?:string) => void>();
  const emit = (event:string,file:{path:string},oldPath?:string) => events.get(event)!(file,oldPath);
  Object.assign(f.plugin.app.vault, {
    getMarkdownFiles: () => [...files.values()],
    getAbstractFileByPath: (path:string) => files.get(path) ?? null,
    on: (event:string,cb:(file:{path:string},oldPath?:string)=>void) => { events.set(event,cb); return {}; },
  });
  let calls=0;
  const server=createServer((req,res)=>{
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
      ++calls;
      assert.equal(req.url,'/v1/embeddings');
      assert.equal(req.headers.authorization,'Bearer fixture-token');
      const payload=JSON.parse(body) as {model:string;input:string[]};
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify({model:payload.model,data:payload.input.map((_,index)=>
        ({object:'embedding',index,embedding:[1,0,0]}))}));
    });
  });
  try {
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');
    await f.plugin.onload();f.layout();await f.internal.initializing;
    await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(enableLegacy);
    await assert.rejects(f.plugin.searchAdvanced(legacyQuery),/MODEL_UNAVAILABLE/);
    await f.plugin.cancelAdvancedWork(); // Ordinary cancellation is not an ownership handoff.
    await assert.rejects(f.plugin.searchAdvanced(legacyQuery),/MODEL_UNAVAILABLE/);
    const space:EmbeddingSpace={model:'fixture',revision:'v1',dimension:3,normalization:'unit-l2',
      serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
    await f.plugin.patchSettings(s=>{
      s.ingestion.enabled=false;
      s.ai.embedding={state:'configured',transport:'local',origin:'http://127.0.0.1:'+addr.port,
        identity:{model:space.model,revision:space.revision},
        limits:{timeoutMs:1500,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}};
    });
    const dense=(f.plugin as unknown as {denseHost:ApiDenseHost}).denseHost;
    const preview=await dense.prepare({kind:'rebuild',paths:['fixture.md'],space});
    const built=await dense.confirm(preview,'synthetic','fixture-token');
    assert.equal(built.status,'ok',JSON.stringify(built));assert.ok(calls>0);

    // Exercise the real registered Vault handlers after the dense epoch changes.
    const extra=Object.assign(new Empty(),{path:'extra.md'});
    files.set(extra.path,extra);await writeFile(join(f.vault,extra.path),'# Extra\nnew synthetic note\n');
    assert.doesNotThrow(()=>emit('create',extra));
    const original=files.get('fixture.md')!;
    await writeFile(join(f.vault,original.path),'# Synthetic\nREQ-LIFE-2: changed.\n');
    assert.doesNotThrow(()=>emit('modify',original));
    await rename(join(f.vault,original.path),join(f.vault,'renamed.md'));
    files.delete(original.path);original.path='renamed.md';files.set(original.path,original);
    assert.doesNotThrow(()=>emit('rename',original,'fixture.md'));
    await f.plugin.standalone!.whenIdle();
    const basic=await f.plugin.standalone!.search({protocolVersion:2,requestId:'handoff',
      query:'REQ-LIFE-2',requestedMode:'lexical',limit:5});
    assert.equal(basic.status,'ok');assert.equal(basic.hits[0]?.sourceId,'renamed.md');
    assert.ok(basic.hits.every(hit=>hit.sourceId!=='fixture.md'));

    await f.plugin.patchSettings(enableLegacy);
    assert.equal(denseLifecycle(f.plugin),undefined);
    // Advanced cannot activate its legacy artifacts or start model work
    // under the native-scope host. The separately tested manager is unchanged.
    let managerCalls=0;
    f.plugin.advancedRetrieval.search=async()=>{managerCalls++;throw Error('unexpected search');};
    f.plugin.advancedIngestion.runner.embed=async()=>{managerCalls++;throw Error('unexpected model');};
    await assert.rejects(f.plugin.searchAdvanced(legacyQuery),/MODEL_UNAVAILABLE/);
    await assert.rejects(f.plugin.indexAdvancedPath('renamed.md',true),/MODEL_UNAVAILABLE/);
    assert.equal(managerCalls,0);
    const final=await f.plugin.standalone!.search({protocolVersion:2,requestId:'still-basic',
      query:'REQ-LIFE-2',requestedMode:'lexical',limit:5});
    assert.equal(final.status,'ok');assert.equal(final.hits[0]?.sourceId,'renamed.md');
  } finally {
    server.closeAllConnections();
    if(server.listening)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    // The final create event schedules a lexical writer independently of legacy.
    // Drain it before the fixture removes its private index directory.
    await f.plugin.standalone?.whenIdle();
    await f.cleanup();
  }
});

test('UX-AC02/05: presentation-only commits persist without revoking the live engine, evidence or dense host', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    await f.plugin.standalone!.whenIdle();
    const engine = f.plugin.standalone;
    const host = (f.plugin as unknown as { denseHost: unknown }).denseHost;
    const before = await f.plugin.api.request({ apiVersion: 1, operation: 'search', request: {
      protocolVersion: 2, requestId: 'mode', query: 'REQ-LIFE-1', requestedMode: 'lexical', limit: 5,
    } });
    assert.equal(before.ok, true);
    const generation = f.plugin.standalone!.status().generationId;
    const searchResponse = f.plugin.searchController.snapshot().response;
    await f.plugin.patchSettings(s => { s.presentationMode = 'expert'; });
    assert.equal(f.plugin.settings.presentationMode, 'expert');
    assert.equal(f.plugin.standalone, engine);
    assert.equal((f.plugin as unknown as { denseHost: unknown }).denseHost, host);
    assert.equal(f.plugin.standalone!.status().generationId, generation);
    assert.deepEqual(f.plugin.searchController.snapshot().response, searchResponse);
    const saved = (f.plugin as unknown as { saved: unknown }).saved;
    assert.equal((saved as { presentationMode: string }).presentationMode, 'expert');
    const decoded = (await import('../plugin/src/search/settings')).parseSettings(saved);
    assert.equal(decoded.presentationMode, 'expert');
    await f.plugin.patchSettings(s => { s.presentationMode = 'basic'; });
    assert.equal(f.plugin.standalone, engine);
    assert.equal(f.plugin.settings.ai.embedding.state, 'disabled');
    assert.deepEqual(f.plugin.searchController.snapshot().response, searchResponse);
  } finally { await f.cleanup(); }
});

test('UX-AC04: failed persistent writes do not commit edited draft or disrupt the existing offline engine', async () => {
  const f = await fixture();
  try {
    await f.plugin.onload(); f.layout(); await f.internal.initializing;
    await f.plugin.standalone!.whenIdle();
    const engine = f.plugin.standalone!;
    const saved = (f.plugin as unknown as { saved: unknown }).saved;
    const previous = structuredClone(f.plugin.settings);
    const original = f.plugin.saveData.bind(f.plugin);
    Object.assign(f.plugin, { saveData: async () => { throw new Error('synthetic private storage refusal'); } });
    try {
      await assert.rejects(f.plugin.patchSettings(s => {
        s.presentationMode = 'expert'; s.topK = 42;
      }));
    } finally { Object.assign(f.plugin, { saveData: original }); }
    assert.deepEqual(f.plugin.settings, previous);
    assert.deepEqual((f.plugin as unknown as { saved: unknown }).saved, saved);
    assert.equal(f.plugin.standalone, engine);
    assert.equal(engine.status().status, 'ready');
  } finally { await f.cleanup(); }
});

for (const role of ['reranking','generation'] as const) {
  test('R1 B-R1-ROLE-01: '+role+' lifecycle preserves independent dense and reciprocal evidence consent', async t => {
    const f=await fixture();
    const file=Object.assign(new Empty(),{path:'fixture.md'});
    Object.assign(f.plugin.app.vault,{getMarkdownFiles:()=>[file],
      getAbstractFileByPath:(path:string)=>path===file.path?file:null});
    let calls=0, denseCalls=0;
    let onDenseRequest:()=>void=()=>{};
    let releaseDense:()=>void=()=>{};
    let onDelayedRequest:()=>void=()=>{};
    const server=createServer((req,res)=>{
      let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
        if(req.url==='/v1/embeddings'){
          denseCalls++;
          const payload=JSON.parse(body) as {model:string;input:string[]};
          releaseDense=()=>{
            res.writeHead(200,{'content-type':'application/json'});
            res.end(JSON.stringify({model:payload.model,data:payload.input.map((_,index)=>
              ({object:'embedding',index,embedding:[1,0,0]}))}));
          };
          onDenseRequest();return;
        }
        calls++;
        if(req.headers.authorization==='Bearer fixture-delay'){onDelayedRequest();return;}
        if(req.headers.authorization==='Bearer fixture-deny'){res.writeHead(401);res.end();return;}
        const payload=JSON.parse(body) as {model:string;documents?:string[]};
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify(req.url==='/v1/rerank'
          ? {model:payload.model,results:payload.documents!.map((_,index)=>({index,relevance_score:1}))}
          : {model:payload.model,usage:{completion_tokens:4},choices:[{index:0,finish_reason:'stop',
            message:{role:'assistant',content:JSON.stringify({claims:[{kind:'quotation',text:'REQ-LIFE-1',citationIds:[0]}]})}}]}));
      });
    });
    const denseUi=(f.plugin as unknown as {denseUi:DenseUiController}).denseUi;
    const c=f.plugin.searchController, other=role==='reranking'?'generation':'reranking';
    const prepare=(credential='fixture-success')=>role==='reranking'?c.prepareRerank():c.prepareGeneration(credential);
    const prepareOther=()=>other==='reranking'?c.prepareRerank():c.prepareGeneration('fixture');
    const cancel=()=>role==='reranking'?c.cancelRerank():c.cancelGeneration();
    const confirm=(preview:ReturnType<typeof prepare>,token:string)=>role==='reranking'
      ?c.rerankConfirmed(preview,'synthetic',token):c.generationConfirmed(preview,'synthetic');
    try {
      await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
      const addr=server.address();assert.ok(addr&&typeof addr!=='string');
      await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
      const identity={model:'fixture',revision:'v1'};
      const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:'+addr.port,identity,
        limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
      await f.plugin.patchSettings(s=>{s.ai.embedding=cfg;s.ai.reranking=cfg;s.ai.generation=cfg;});
      await f.plugin.standalone!.whenIdle();
      // Provision only this in-process synthetic server through the trusted host seam.
      const profileHost=c as unknown as {
        rerankProfiles:{installSyntheticFixture(config:typeof cfg,scopeId:string,fixtureId:string):unknown};
        rerankPort:{scopeId():string};
      };
      profileHost.rerankProfiles.installSyntheticFixture(cfg,profileHost.rerankPort.scopeId(),'role-lifecycle-fixture');

      const lexical=await c.search({protocolVersion:2,requestId:'role-lexical',query:'REQ-LIFE-1',requestedMode:'lexical',limit:5});
      assert.ok(lexical.ok&&lexical.value.hits.length>0);
      const space:EmbeddingSpace={...identity,dimension:3,normalization:'unit-l2',
        serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
      const request={protocolVersion:2,requestId:'role-d8',query:'REQ-LIFE-1',requestedMode:'dense',
        matchMode:'terms',scope:['fixture.md'],limit:1} as const;

      // Reproduce the review finding with an expired preview and a newly staged D8 slot.
      t.mock.timers.enable({apis:['setTimeout']});
      const expired=prepare();t.mock.timers.tick(300000);t.mock.timers.reset();
      assert.deepEqual(c.evidenceOperationStatus(role),{phase:'failed',error:'CANCELLED'});
      const staged=await f.plugin.denseApi.request({apiVersion:1,operation:'submit',request,space});
      assert.ok(staged.ok&&staged.value&&'operationId' in staged.value);
      const operationId=staged.value.operationId;
      const denseStatus=()=>f.plugin.denseApi.request({apiVersion:1,operation:'status',operationId});
      const pending=await denseStatus();
      assert.ok(pending.ok&&pending.value&&'phase' in pending.value&&pending.value.phase==='pending');
      const reciprocal=prepareOther();
      const unchanged=async()=>{
        assert.deepEqual(await denseStatus(),pending);
        assert.equal(c.isEvidencePreviewCurrent(other,reciprocal.sequence),true);
        assert.deepEqual(c.snapshot().response,lexical.value);
      };
      cancel();cancel();await unchanged();
      await assert.rejects(confirm(expired,'fixture-success'),{message:'DISCLOSURE_DENIED'});
      assert.equal(calls,0);await unchanged();
      t.mock.timers.enable({apis:['setTimeout']});
      prepare();t.mock.timers.tick(300000);t.mock.timers.reset();
      assert.deepEqual(c.evidenceOperationStatus(role),{phase:'failed',error:'CANCELLED'});
      await unchanged();
      const superseded=prepare();const replacement=prepare();
      assert.equal(c.isEvidencePreviewCurrent(role,superseded.sequence),false);
      const successful=confirm(replacement,'fixture-success');
      assert.equal(c.evidenceOperationStatus(role).phase,'busy');await unchanged();
      await successful;
      assert.equal(c.evidenceOperationStatus(role).phase,'complete');assert.equal(calls,1);await unchanged();
      await confirm(prepare('fixture-deny'),'fixture-deny');
      assert.deepEqual(c.evidenceOperationStatus(role),{phase:'failed',error:'UNAUTHENTICATED'});
      assert.equal(calls,2);await unchanged();
      const entered=new Promise<void>(resolve=>{onDelayedRequest=resolve;});
      const running=confirm(prepare('fixture-delay'),'fixture-delay');
      await Promise.race([entered,running.then(()=>{throw Error('request did not enter fixture');})]);
      await unchanged();cancel();await running;
      assert.deepEqual(c.evidenceOperationStatus(role),{phase:'failed',error:'CANCELLED'});
      assert.equal(calls,3);await unchanged();

      // Review the very same D8 request, then check owner-bound preview survival.
      const owner=Symbol('machine-review');
      const machine=(f.plugin as unknown as {denseMachine:{review(owner:symbol):Promise<void>}}).denseMachine;
      await machine.review(owner);
      const reviewed=denseUi.snapshot(owner);
      assert.equal(reviewed.phase,'preview');
      const second=prepare();await confirm(second,'fixture-success');
      assert.equal(c.evidenceOperationStatus(role).phase,'complete');
      assert.deepEqual(denseUi.snapshot(owner),reviewed);
      assert.equal(c.isEvidencePreviewCurrent(other,reciprocal.sequence),true);
      const cancelled=await f.plugin.denseApi.request({apiVersion:1,operation:'cancel',operationId});
      assert.ok(cancelled.ok);

      // Manual dense uses the same host but a distinct owner; evidence changes must not revoke it.
      const manual=Symbol('manual-dense');
      await denseUi.prepare(manual,{kind:'rebuild',paths:['fixture.md'],space});
      const manualPreview=denseUi.snapshot(manual);assert.equal(manualPreview.phase,'preview');
      await confirm(prepare('fixture-deny'),'fixture-deny');cancel();
      assert.deepEqual(denseUi.snapshot(manual),manualPreview);
      assert.equal(c.isEvidencePreviewCurrent(other,reciprocal.sequence),true);
      assert.equal(calls,5);assert.equal(denseCalls,0);
      // A live, authorized synthetic embedding call must survive evidence-only transitions.
      assert.ok(manualPreview.phase==='preview');
      const denseEntered=new Promise<void>(resolve=>{onDenseRequest=resolve;});
      const denseRunning=denseUi.confirm(manual,manualPreview.preview.nonce,'synthetic','fixture-success');
      await Promise.race([denseEntered,denseRunning.then(()=>{throw Error('dense request did not enter fixture');})]);
      assert.equal(denseUi.operationStatus().phase,'busy');
      await confirm(prepare(),'fixture-success');cancel();
      assert.equal(denseUi.operationStatus().phase,'busy');
      assert.equal(c.isEvidencePreviewCurrent(other,reciprocal.sequence),true);
      releaseDense();await denseRunning;
      assert.equal(denseUi.operationStatus().phase,'complete');
      assert.equal(denseCalls,1);assert.equal(calls,6);
      assert.deepEqual(c.snapshot().response,lexical.value);
      // The shared lexical/source fence must still revoke every role.
      const final=prepare();
      let observedIdle=false, invoked=false;
      const off=c.subscribeEvidence(()=>{
        if(invoked)return;
        invoked=true;c.invalidate();
        observedIdle=denseUi.snapshot(manual).phase==='idle';
      });
      cancel();off();
      assert.equal(invoked,true);assert.equal(observedIdle,true);
      assert.equal(denseUi.snapshot(manual).phase,'idle');
      assert.equal(c.isEvidencePreviewCurrent(role,final.sequence),false);
      assert.equal(c.isEvidencePreviewCurrent(other,reciprocal.sequence),false);
      assert.equal(c.snapshot().response,null);
      assert.equal(calls,6);assert.equal(denseCalls,1);
    } finally {
      t.mock.timers.reset();
      server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
      await f.cleanup();
    }
  });
}

// LIFE-09: real plugin wiring, synthetic editor/source port. No AI/HTTP required.
for (const boundary of ['first-read','editor-open'] as const) {
  for (const transition of ['search','configure','detach','dispose','settings'] as const) {
    test('LIFE-09: '+boundary+' / '+transition+' revokes lexical navigation with both dense owners idle',async()=>{
      const f=await fixture(),c=f.plugin.searchController;
      const gate=deferredDrain(),entered=deferredDrain();
      const bytes=Buffer.from('alpha synthetic fixture\n'),generationId=hash('nav-generation');
      const doc=parseMarkdown('fixture.md',bytes,hash('nav-root'));
      const evidence:EvidenceHit={sourceId:'fixture.md',sourceSha256:doc.sha256,originalExcerpt:doc.blocks[0]!.originalText,
        sourceLocators:[doc.blocks[0]!.locator],rank:1,lexicalRank:1,retrievalMode:'lexical',
        indexGenerationId:generationId,score:1,headings:[],wikiLinks:[],properties:[]};
      let reads=0,opens=0,selections=0,blocked=true;
      const file={path:'fixture.md'};
      const nav=new SourceNavigator({read:async()=>{
        reads++;
        if(blocked&&boundary==='first-read'&&reads===1){entered.release();await gate.promise;}
        return bytes;
      }},{
        exact:()=>file,open:async()=>{
          opens++;
          if(blocked&&boundary==='editor-open'){entered.release();await gate.promise;}
          return {text:()=>bytes.toString(),select:()=>{selections++;}};
        },
      });
      const counts=()=>({reads,opens,selections});
      const engine={
        search:async(r:SearchRequest):Promise<SearchResponse>=>({protocolVersion:2,requestId:r.query,
          requestedMode:'lexical',executedMode:'lexical',status:'ok',indexGenerationId:generationId,hits:[evidence],
          capabilityReadiness:{lexical:'ready',dense:'unavailable'},error:null,staleSourceCount:0}),
        status:():EngineState=>({status:'ready',generationId,sources:1,records:1,busy:false,error:null,maintenanceWarning:null}),
        cancel:()=>true,resume:()=>{},rebuild:()=>{},
      };
      Object.assign(f.plugin,{navigator:nav});
      c.attach(engine);
      try{
        assert.equal((await c.search(uiRequest('old',1))).ok,true);
        const opening=c.open(0);
        await navigationWatchdog(entered.promise);
        if(transition==='search')assert.equal((await navigationWatchdog(c.search(uiRequest('new',1)))).ok,true);
        else if(transition==='configure')c.configure(true,false);
        else if(transition==='settings')await f.plugin.patchSettings(s=>{s.topK=s.topK===1?2:1;});
        else c[transition]();
        const before=counts();
        blocked=false;gate.release();
        assert.equal((await navigationWatchdog(opening)).ok,false);
        assert.deepEqual(counts(),before,'revoked navigation must not dispatch further reads, open or selection');
        if(transition==='search')assert.equal(c.snapshot().response?.requestId,'new');
        if(transition!=='dispose'){
          c.attach(engine);
          assert.equal((await navigationWatchdog(c.search(uiRequest('recovery',1)))).ok,true);
          assert.equal((await navigationWatchdog(c.open(0))).ok,true);
          assert.equal(selections,1);
        }
      }finally{gate.release();await f.cleanup();}
    });
  }
}
async function navigationWatchdog<T>(work:Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('NAVIGATION_WATCHDOG')),1000);})]);}
  finally{clearTimeout(timer);}
}

test('B-R2-LIFE: failed settings shared retirement must deny lexical navigation until recovery',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const bytes=Buffer.from('alpha synthetic fixture\n'),generationId=hash('review-nav-generation');
  const doc=parseMarkdown('fixture.md',bytes,hash('review-nav-root'));
  const evidence:EvidenceHit={sourceId:'fixture.md',sourceSha256:doc.sha256,originalExcerpt:doc.blocks[0]!.originalText,
    sourceLocators:[doc.blocks[0]!.locator],rank:1,lexicalRank:1,retrievalMode:'lexical',
    indexGenerationId:generationId,score:1,headings:[],wikiLinks:[],properties:[]};
  const file={path:'fixture.md'};
  let reads=0,opens=0,fail=false;
  const nav=new SourceNavigator({read:async()=>{reads++;return bytes;}},{
    exact:()=>file,open:async()=>{opens++;return {text:()=>bytes.toString(),select:()=>{}};}
  });
  const denseHost={prepare:async()=>({nonce:'synthetic',expiresUnixMs:Date.now()+100000}),
    invalidate:()=>{if(fail)throw Error('synthetic retirement failure');}};
  const denseUi=(f.plugin as unknown as {denseUi:DenseUiController}).denseUi;
  Object.assign(f.plugin,{navigator:nav,denseHost});
  c.attach({search:async(r:SearchRequest):Promise<SearchResponse>=>({protocolVersion:2,requestId:r.query,
    requestedMode:'lexical',executedMode:'lexical',status:'ok',indexGenerationId:generationId,hits:[evidence],
    capabilityReadiness:{lexical:'ready',dense:'unavailable'},error:null,staleSourceCount:0}),
    status:()=>({status:'ready',generationId,sources:1,records:1,busy:false,error:null,maintenanceWarning:null}),
    cancel:()=>true,resume:()=>{},rebuild:()=>{}});
  try {
    assert.equal((await c.search(uiRequest('old',1))).ok,true);
    const owner=Symbol('review-owner');
    await denseUi.prepare(owner,{} as never);
    assert.equal(denseUi.snapshot(owner).phase,'preview');
    fail=true;
    await assert.rejects(f.plugin.patchSettings(s=>{s.topK=s.topK===1?2:1;}),/synthetic retirement failure/);
    assert.equal(denseUi.authority.admissionClosed(),true);
    const result=await c.open(0);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal(result.ok,false,'lexical navigation must remain closed after failed trusted retirement');
    assert.equal(reads,0);
    assert.equal(opens,0);
    assert.throws(()=>c.prepareGeneration('fixture'));
    assert.throws(()=>c.prepareRerank());
    assert.equal((await c.search(uiRequest('denied',1))).ok,false);
    fail=false;
    await f.plugin.patchSettings(s=>{s.topK=s.topK===1?2:1;});
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal((await c.search(uiRequest('recovered',1))).ok,true);
    assert.equal((await c.open(0)).ok,true);
  } finally {fail=false;Object.assign(f.plugin,{denseHost:undefined});await f.cleanup();}
});

test('B-R2-LIFE: disabling generation with pending settings save must revoke existing preview',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  Object.assign(f.plugin.app.vault,{getMarkdownFiles:()=>[file],
    getAbstractFileByPath:(p:string)=>p===file.path?file:null});
  const entered=deferredDrain(),gate=deferredDrain();
  let verifies=0;
  const original=f.plugin.saveData.bind(f.plugin);
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
      limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const preview=c.prepareGeneration('fixture');
    Object.assign(f.plugin,{verifyAiEvidence:async()=>{verifies++;throw Error('synthetic stop before HTTP');},
      saveData:async(v:unknown)=>{entered.release();await gate.promise;await original(v);}});
    const disable=f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};});
    await navigationWatchdog(entered.promise);
    const current=c.isEvidencePreviewCurrent('generation',preview.sequence);
    await c.generationConfirmed(preview,'synthetic').catch(()=>{});
    assert.equal(current,false);
    gate.release();await disable;
    assert.equal(verifies,0,'old consent must not read sources after role-disable transition begins');
  }finally{gate.release();Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

for (const role of ['reranking','generation'] as const) {
  for (const stage of ['preview','verification','transport'] as const) {
    test(`B-R2-LIFE-11 ${role} ${stage} save failure revokes consent and permits fresh recovery`,async()=>{
      const active=stage!=='preview';
      const f=await fixture(),c=f.plugin.searchController;
      const transportEntered=deferredDrain();
      let sends=0;
      const server=createServer((req,_res)=>{req.resume();req.on('end',()=>{sends++;transportEntered.release();});});
      const saveEntered=deferredDrain(),saveGate=deferredDrain(),verifyEntered=deferredDrain(),verifyGate=deferredDrain();
      const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
        limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
      const original=f.plugin.saveData.bind(f.plugin);
      let verifies=0;
      const prepare=()=>role==='reranking'?c.prepareRerank():c.prepareGeneration('fixture');
      const confirm=(p:ReturnType<typeof prepare>)=>role==='reranking'
        ?c.rerankConfirmed(p,'synthetic','fixture'):c.generationConfirmed(p,'synthetic');
      const provision=()=>{
        const host=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof cfg,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
        host.rerankProfiles.installSyntheticFixture(cfg,host.rerankPort.scopeId(),'settings-fixture');
      };
      try {
        if(stage==='transport') {
          await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
          const address=server.address();assert.ok(address&&typeof address!=='string');
          Object.assign(cfg,{origin:'http://127.0.0.1:'+address.port});
          verifyGate.release();
        }
        await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
        await f.plugin.patchSettings(s=>{s.ai.reranking=cfg;s.ai.generation=cfg;});
        provision();
        assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
        const preview=prepare();
        const other=role==='reranking'?c.prepareGeneration('fixture'):c.prepareRerank();
        Object.assign(f.plugin,{verifyAiEvidence:async()=>{verifies++;verifyEntered.release();await verifyGate.promise;},
          saveData:async()=>{saveEntered.release();await saveGate.promise;throw Error('synthetic save failure');}});
        const operation=active?confirm(preview):undefined;
        if(active)await navigationWatchdog(verifyEntered.promise);
        if(stage==='transport')await navigationWatchdog(transportEntered.promise);
        const saving=f.plugin.patchSettings(s=>{s.ai[role]={state:'disabled'};});
        const rejected=assert.rejects(saving,/synthetic save failure/);
        await navigationWatchdog(saveEntered.promise);
        assert.equal(c.sharedAuthorityTransition(),true);
        assert.equal(c.isEvidencePreviewCurrent(role,preview.sequence),false);
        assert.equal(c.isEvidencePreviewCurrent(role==='reranking'?'generation':'reranking',other.sequence),false);
        assert.throws(()=>c.prepareGeneration('fixture'));assert.throws(()=>c.prepareRerank());
        assert.equal((await c.search(uiRequest('blocked',1))).ok,false);
        assert.equal(c.control('resume').ok,false);
        await assert.rejects(confirm(preview));
        if(operation)await navigationWatchdog(operation);
        assert.equal(verifies,active?1:0);
        assert.equal(sends,stage==='transport'?1:0);
        saveGate.release();await rejected;
        assert.equal(f.plugin.settings.ai[role].state,'configured');
        assert.equal(c.isEvidencePreviewCurrent(role,preview.sequence),false);
        await assert.rejects(confirm(preview));
        verifyGate.release();
        Object.assign(f.plugin,{saveData:original});
        await f.plugin.patchSettings(s=>{s.topK=s.topK===1?2:1;});
        assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
        // The shared search/consent revision is retired, but an unrelated role
        // preference cannot revoke the exact still-current reranker capability.
        if(role==='reranking') { assert.throws(()=>c.prepareRerank());provision(); }
        else { const freshRerank=c.prepareRerank();assert.equal(c.isEvidencePreviewCurrent('reranking',freshRerank.sequence),true); }
        const fresh=prepare();assert.equal(c.isEvidencePreviewCurrent(role,fresh.sequence),true);
        f.plugin.onunload();
        assert.equal(c.sharedAuthorityTransition(),true);
        await assert.rejects(confirm(fresh));
        assert.equal(verifies,active?1:0);
        assert.equal(sends,stage==='transport'?1:0);
      }finally{saveGate.release();verifyGate.release();Object.assign(f.plugin,{saveData:original});await f.cleanup();
        server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));}
    });
  }
}

test('B-R2-LIFE-11 persisted disable remains committed after post-save trusted hook failure',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const original=f.plugin.saveData.bind(f.plugin);
  let fail=false;
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const preview=c.prepareGeneration('fixture');
    const nav=(f.plugin as unknown as {navigator:SourceNavigator<unknown>}).navigator;
    const invalidate=nav.invalidate.bind(nav);
    Object.assign(nav,{invalidate:()=>{if(fail)throw Error('synthetic post-save retirement failure');invalidate();}});
    Object.assign(f.plugin,{saveData:async(v:unknown)=>{await original(v);fail=true;}});
    await f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};});
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal((f.plugin as unknown as {saved:{ai:{generation:{state:string}}}}).saved.ai.generation.state,'disabled');
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal(c.isEvidencePreviewCurrent('generation',preview.sequence),false);
    await assert.rejects(c.generationConfirmed(preview,'synthetic'));
    assert.equal((await c.open(0)).ok,false);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    fail=false;
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    assert.throws(()=>c.prepareGeneration('fixture'));
    await assert.rejects(c.generationConfirmed(preview,'synthetic'));
  }finally{fail=false;Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

test('B-R2-LIFE-10 failed trusted retirement is not retried within its lexical observer wave',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  let fail=false,attempts=0;
  const original=f.plugin.saveData.bind(f.plugin);
  let off=()=>{};
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    const nav=(f.plugin as unknown as {navigator:SourceNavigator<unknown>}).navigator;
    const invalidate=nav.invalidate.bind(nav);
    Object.assign(nav,{invalidate:()=>{attempts++;if(fail)throw Error('synthetic retirement failure');invalidate();}});
    fail=true;
    await assert.rejects(f.plugin.patchSettings(s=>{s.topK=s.topK===1?2:1;}));
    const nested:Promise<unknown>[]=[];
    off=c.subscribe(()=>{
      const before=attempts;
      nested.push(c.search(uiRequest('nested',1)).then(result=>assert.equal(result.ok,false)));
      assert.equal(c.control('resume').ok,false);
      assert.equal(attempts,before,'fault recovery must wait for a later external transition');
    });
    const before=attempts;
    assert.equal((await c.search(uiRequest('retry',1))).ok,false);
    await Promise.all(nested);
    assert.equal(attempts,before+1);
    assert.equal(nested.length,1);
    assert.equal(c.sharedAuthorityTransition(),true);
    off();fail=false;
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
  }finally{off();fail=false;Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

test('B-R2-LIFE-11 unload during a pending disable save cannot restore admission',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const original=f.plugin.saveData.bind(f.plugin),entered=deferredDrain(),gate=deferredDrain();
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  let verifies=0;
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const preview=c.prepareGeneration('fixture');
    Object.assign(f.plugin,{saveData:async(v:unknown)=>{entered.release();await gate.promise;await original(v);},
      verifyAiEvidence:async()=>{verifies++;throw Error('unexpected verification');}});
    const saving=f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};});
    await navigationWatchdog(entered.promise);
    f.plugin.onunload();gate.release();await saving;
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal(c.isEvidencePreviewCurrent('generation',preview.sequence),false);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    assert.equal((await c.open(0)).ok,false);
    await assert.rejects(c.generationConfirmed(preview,'synthetic'));
    assert.equal(verifies,0);
  }finally{gate.release();Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

test('B-R2-LIFE-10 pause command uses the same trusted retirement fault boundary',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  let fail=false,attempts=0;
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const host=(f.plugin as unknown as {denseHost:ApiDenseHost}).denseHost;
    const invalidate=host.invalidate.bind(host);
    Object.assign(host,{invalidate:(path?:string)=>{attempts++;if(fail)throw Error('synthetic idle host retirement failure');invalidate(path);}});
    fail=true;
    await f.plugin.controlSearch('pause');
    assert.equal(attempts,1);
    assert.equal(f.plugin.settings.paused,false);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.open(0)).ok,false);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    fail=false;
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
  }finally{fail=false;await f.cleanup();}
});

test('B-R2-LIFE-11 pending presentation-only save preserves both independent previews',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const original=f.plugin.saveData.bind(f.plugin),entered=deferredDrain(),gate=deferredDrain();
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;s.ai.reranking=cfg;});
    const host=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof cfg,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
    host.rerankProfiles.installSyntheticFixture(cfg,host.rerankPort.scopeId(),'presentation-fixture');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const generation=c.prepareGeneration('fixture'),rerank=c.prepareRerank();
    Object.assign(f.plugin,{saveData:async()=>{entered.release();await gate.promise;throw Error('synthetic presentation save failure');}});
    const saving=f.plugin.patchSettings(s=>{s.presentationMode='expert';});
    const rejected=assert.rejects(saving);
    await navigationWatchdog(entered.promise);
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal(c.isEvidencePreviewCurrent('generation',generation.sequence),true);
    assert.equal(c.isEvidencePreviewCurrent('reranking',rerank.sequence),true);
    gate.release();await rejected;
    assert.equal(c.isEvidencePreviewCurrent('generation',generation.sequence),true);
    assert.equal(c.isEvidencePreviewCurrent('reranking',rerank.sequence),true);
  }finally{gate.release();Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

test('B-R2-LIFE-12: a write-then-reject disable remains fenced until durable settings are reconciled',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const original=f.plugin.saveData.bind(f.plugin);
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  let verifies=0;
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const old=c.prepareGeneration('fixture');
    Object.assign(f.plugin,{verifyAiEvidence:async()=>{verifies++;throw Error('synthetic stop before HTTP');},
      saveData:async(v:unknown)=>{await original(v);throw Error('synthetic ambiguous persistence');}});
    await assert.rejects(f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};}),/synthetic ambiguous persistence/);
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    assert.equal(c.isEvidencePreviewCurrent('generation',old.sequence),false);
    await assert.rejects(c.generationConfirmed(old,'synthetic'));
    assert.throws(()=>c.prepareGeneration('fixture'));
    Object.assign(f.plugin,{saveData:original});
    await f.plugin.patchSettings(s=>{s.topK=s.topK===1?2:1;});
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    assert.throws(()=>c.prepareGeneration('fixture'));
    assert.equal(verifies,0);
  } finally {Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

test('B-R2-LIFE-12: recovery retires the original failed host before a replacement',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const internal=f.plugin as unknown as {denseHost:ApiDenseHost};
  let old:ApiDenseHost|undefined,fail=true,originalAttempts=0,replacementAttempts=0;
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    old=internal.denseHost;assert.ok(old);
    const invalidate=old.invalidate.bind(old);
    Object.assign(old,{invalidate:(path?:string)=>{originalAttempts++;if(fail)throw Error('synthetic original owner');invalidate(path);}});
    await assert.rejects(f.plugin.patchSettings(s=>{s.topK=2;}),/synthetic original owner/);
    const replacement={invalidate:()=>{replacementAttempts++;}} as unknown as ApiDenseHost;
    internal.denseHost=replacement;
    await assert.rejects(f.plugin.patchSettings(s=>{s.topK=3;}),/synthetic original owner/);
    assert.equal(originalAttempts,2);
    assert.equal(replacementAttempts,0);
    assert.equal(c.sharedAuthorityTransition(),true);
    fail=false;
    await f.plugin.patchSettings(s=>{s.topK=3;});
    assert.equal(originalAttempts,3);
    assert.equal(replacementAttempts,1);
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
  } finally {fail=false;if(old)internal.denseHost=old;await f.cleanup();}
});

test('B-R2-LIFE-12: a persisted runtime change with failed application requires explicit repair',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  let restore=()=>{};
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const old=c.prepareGeneration('fixture'),engine=f.plugin.standalone!;
    const cancel=engine.cancel.bind(engine);
    restore=()=>{Object.assign(engine,{cancel});};
    Object.assign(engine,{cancel:()=>{throw Error('synthetic apply failure');}});
    await assert.rejects(f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};s.paused=true;}),/synthetic apply failure/);
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    await assert.rejects(c.generationConfirmed(old,'synthetic'));
    restore();
    await f.plugin.updateSettings(structuredClone(f.plugin.settings));
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.throws(()=>c.prepareGeneration('fixture'));
  } finally {restore();await f.cleanup();}
});

test('B-R2-LIFE-12: replacement plugin cannot load stale settings during an old pending write',async()=>{
  const f=await fixture(),entered=deferredDrain(),gate=deferredDrain();
  const original=f.plugin.saveData.bind(f.plugin);
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  let replacement:InstanceType<typeof PluginClass>|undefined,loads=0;
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    Object.assign(f.plugin,{saveData:async(v:unknown)=>{entered.release();await gate.promise;await original(v);}});
    const saving=f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};});
    await navigationWatchdog(entered.promise);
    f.plugin.onunload();
    replacement=new PluginClass(f.plugin.app,{id:'oks-synthetic-evidence'} as never);
    Object.assign(replacement,{app:f.plugin.app,manifest:{id:'oks-synthetic-evidence'},
      loadData:async()=>{loads++;return f.plugin.loadData();}});
    const loading=replacement.onload();
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(loads,0,'replacement must not read during the previous write');
    gate.release();await saving;await navigationWatchdog(loading);
    assert.equal(loads,1);
    assert.equal(replacement.settings.ai.generation.state,'disabled');
    assert.throws(()=>replacement!.searchController.prepareGeneration('fixture'));
  } finally {gate.release();replacement?.onunload();Object.assign(f.plugin,{saveData:original});await f.cleanup();}
});

test('B-R2-LIFE-12: a rejected write with unavailable readback retains the requested disable for explicit retry',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const save=f.plugin.saveData.bind(f.plugin),load=f.plugin.loadData.bind(f.plugin);
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  try {
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    Object.assign(f.plugin,{saveData:async()=>{throw Error('synthetic write failure');},
      loadData:async()=>{throw Error('synthetic readback failure');}});
    await assert.rejects(f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};}),/synthetic write failure/);
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    Object.assign(f.plugin,{saveData:save,loadData:load});
    await f.plugin.updateSettings(structuredClone(f.plugin.settings));
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    assert.throws(()=>c.prepareGeneration('fixture'));
  }finally{Object.assign(f.plugin,{saveData:save,loadData:load});await f.cleanup();}
});

test('B-R2-LIFE-12: committed disable does not perform the obsolete duplicate idle-host retirement',async()=>{
  const f=await fixture(),c=f.plugin.searchController;
  const cfg={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'fixture',revision:'v1'},
    limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}} as const;
  let attempts=0,restore=()=>{};
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    await f.plugin.patchSettings(s=>{s.ai.generation=cfg;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const old=c.prepareGeneration('fixture');
    const host=(f.plugin as unknown as {denseHost:ApiDenseHost}).denseHost;
    const invalidate=host.invalidate.bind(host);
    restore=()=>{Object.assign(host,{invalidate});};
    Object.assign(host,{invalidate:(path?:string)=>{attempts++;if(attempts===2)throw Error('synthetic second retirement failure');invalidate(path);}});
    await f.plugin.patchSettings(s=>{s.ai.generation={state:'disabled'};});
    assert.equal(attempts,1);
    assert.equal(f.plugin.settings.ai.generation.state,'disabled');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    assert.throws(()=>c.prepareGeneration('fixture'));
    await assert.rejects(c.generationConfirmed(old,'synthetic'));
  }finally{restore();await f.cleanup();}
});

const reloadFixtureConfig = {state:'configured',transport:'local',origin:'http://127.0.0.1:1',
  identity:{model:'fixture',revision:'v1'},limits:{timeoutMs:2000,maxInputBytes:4096,maxCandidates:8,
    maxOutputTokens:32,maxConcurrent:1}} as const;

for (const role of ['generation','reranking'] as const) {
  test('B-R2-LIFE-13: reentrant retirement unload cancels undispatched '+role+' save and queued edits',async()=>{
    const f=await fixture(),old=f.plugin,c=old.searchController;
    let replacement:InstanceType<typeof PluginClass>|undefined,loading:Promise<void>|undefined;
    let writes=0,reads=0,queued=0,verifies=0;
    const save=old.saveData.bind(old);
    try {
      await old.onload();f.layout();await f.internal.initializing;await old.standalone!.whenIdle();
      await old.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.reranking=reloadFixtureConfig;});
      const host=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof reloadFixtureConfig,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
      host.rerankProfiles.installSyntheticFixture(reloadFixtureConfig,host.rerankPort.scopeId(),'reload-fixture');
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
      const generation=c.prepareGeneration('fixture'),rerank=c.prepareRerank();
      Object.assign(old,{saveData:async(v:unknown)=>{writes++;await save(v);},
        verifyAiEvidence:async()=>{verifies++;throw Error('unexpected verification');}});
      let once=false;
      c.subscribe(()=>{
        if(once)return;once=true;old.onunload();
        replacement=new PluginClass(old.app,old.manifest);
        Object.assign(replacement,{app:old.app,manifest:old.manifest,loadData:async()=>{reads++;return old.loadData();}});
        loading=replacement.onload();
      });
      const changing=old.patchSettings(s=>{s.ai[role]={state:'disabled'};});
      const later=old.patchSettings(s=>{queued++;s.topK=2;});
      await navigationWatchdog(Promise.all([changing,later]));
      assert.ok(loading);await navigationWatchdog(loading);
      assert.equal(writes,0);assert.equal(queued,0);assert.equal(reads,1);
      assert.deepEqual(replacement!.settings,await old.loadData());
      assert.equal(replacement!.settings.ai[role].state,'configured','cancelled write must not pretend to commit');
      assert.equal(c.sharedAuthorityTransition(),true);
      assert.equal(c.isEvidencePreviewCurrent('generation',generation.sequence),false);
      assert.equal(c.isEvidencePreviewCurrent('reranking',rerank.sequence),false);
      await assert.rejects(c.generationConfirmed(generation,'synthetic'));
      await assert.rejects(c.rerankConfirmed(rerank,'synthetic','fixture'));
      assert.equal(verifies,0);
    }finally{replacement?.onunload();Object.assign(old,{saveData:save});await f.cleanup();}
  });
}

for (const rejects of [false,true]) {
  test('B-R2-LIFE-13: replacement reads dispatched '+(rejects?'write-then-reject':'successful write')+'; queued writes cannot resume',async()=>{
    const f=await fixture(),old=f.plugin,entered=deferredDrain(),gate=deferredDrain();
    const save=old.saveData.bind(old);
    let replacement:InstanceType<typeof PluginClass>|undefined,reads=0,writes=0,queued=0,readbacks=0,verifies=0;
    try {
      await old.onload();f.layout();await f.internal.initializing;await old.standalone!.whenIdle();
      await old.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.reranking=reloadFixtureConfig;});
      const load=old.loadData.bind(old);
      Object.assign(old,{loadData:async()=>{readbacks++;return load();},
        saveData:async(v:unknown)=>{writes++;entered.release();await gate.promise;await save(v);if(rejects)throw Error('synthetic committed rejection');}});
      const changing=old.patchSettings(s=>{s.ai.generation={state:'disabled'};s.ai.reranking={state:'disabled'};});
      const settled=rejects?assert.rejects(changing,/synthetic committed rejection/):changing;
      await navigationWatchdog(entered.promise);
      const later=old.patchSettings(s=>{queued++;s.ai.generation=reloadFixtureConfig;});
      old.onunload();
      replacement=new PluginClass(old.app,old.manifest);
      Object.assign(replacement,{app:old.app,manifest:old.manifest,loadData:async()=>{reads++;return load();},
        verifyAiEvidence:async()=>{verifies++;throw Error('unexpected verification');}});
      const loading=replacement.onload();
      await new Promise<void>(resolve=>setImmediate(resolve));
      assert.equal(reads,0);
      gate.release();await settled;await later;await navigationWatchdog(loading);
      assert.equal(writes,1);assert.equal(queued,0);assert.equal(readbacks,0);assert.equal(reads,1);
      assert.deepEqual(replacement.settings,await load());
      assert.equal(replacement.settings.ai.generation.state,'disabled');
      assert.equal(replacement.settings.ai.reranking.state,'disabled');
      f.layout();await (replacement as unknown as {initializing:Promise<void>}).initializing;
      await replacement.standalone!.whenIdle();
      const c=replacement.searchController;
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
      assert.throws(()=>c.prepareGeneration('fixture'));assert.throws(()=>c.prepareRerank());
      assert.equal(verifies,0);
    }finally{
      gate.release();
      if(replacement){await (replacement as unknown as {stopStandalone():Promise<void>}).stopStandalone();replacement.onunload();}
      Object.assign(old,{saveData:save});await f.cleanup();
    }
  });
}

test('B-R2-LIFE-13: terminal unload before presentation save dispatch cancels the reserved write',async()=>{
  const f=await fixture(),old=f.plugin,save=old.saveData.bind(old);
  let writes=0;
  try {
    await old.onload();
    Object.assign(old,{saveData:async(v:unknown)=>{writes++;await save(v);}});
    await old.patchSettings(s=>{s.presentationMode='expert';queueMicrotask(()=>old.onunload());});
    assert.equal(writes,0);
    assert.equal(old.settings.presentationMode,'basic');
    assert.equal(old.searchController.sharedAuthorityTransition(),true);
  }finally{Object.assign(old,{saveData:save});await f.cleanup();}
});

test('B-R2-LIFE-14: terminal callbacks see one closed search snapshot, never re-admit consent, D8 or navigation',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const internals=p as unknown as {denseUi:DenseUiController;denseMachine:import('../plugin/src/ai/dense-machine').DenseMachine};
  const {denseUi,denseMachine}=internals;
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  const owner=Symbol('terminal-review'),observations:string[]=[];
  const replies:Promise<unknown>[]=[];
  let dispatches=0,reads=0,navReads=0,evidenceNotifications=0,throwing=0;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    await p.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.reranking=reloadFixtureConfig;s.ai.embedding=reloadFixtureConfig;});
    const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof reloadFixtureConfig,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
    profiles.rerankProfiles.installSyntheticFixture(reloadFixtureConfig,profiles.rerankPort.scopeId(),'terminal-fixture');
    const lexical=await c.search(uiRequest('REQ-LIFE-1',1));assert.ok(lexical.ok&&lexical.value.hits.length>0);
    const g=c.prepareGeneration('fixture'),r=c.prepareRerank();
    const space:EmbeddingSpace={...reloadFixtureConfig.identity,dimension:3,normalization:'unit-l2',
      serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
    const submit={apiVersion:1,operation:'submit',request:{protocolVersion:2,requestId:'terminal-d8',
      query:'REQ-LIFE-1',requestedMode:'dense',matchMode:'terms',scope:['fixture.md'],limit:1},space};
    const staged=await p.denseApi.request(submit);
    assert.ok(staged.ok&&staged.value&&'operationId' in staged.value);
    const operationId=staged.value.operationId;
    await denseMachine.review(owner);assert.equal(denseUi.snapshot(owner).phase,'preview');
    const engine=p.standalone!,search=engine.search.bind(engine);
    Object.assign(engine,{search:(input:SearchRequest)=>{dispatches++;return search(input);}});
    Object.assign(p,{verifyAiEvidence:async()=>{reads++;throw Error('unexpected verification');}});
    const nav=new SourceNavigator({read:async()=>{navReads++;return Buffer.from('unexpected');}},
      {exact:()=>{navReads++;return file;},open:async()=>{throw Error('unexpected navigation');}});
    Object.assign(p,{navigator:nav});
    const denied=(action:()=>unknown):boolean=>{try{action();return false;}catch{return true;}};
    const observe=(source:string):void=>{
      observations.push(source);
      const closed=c.sharedAuthorityTransition()&&!c.isEvidencePreviewCurrent('generation',g.sequence)
        &&!c.isEvidencePreviewCurrent('reranking',r.sequence)&&denied(()=>c.prepareGeneration('fixture'))&&denied(()=>c.prepareRerank())
        &&c.snapshot().response===null&&c.evidenceOperationStatus('generation').phase==='idle'
        &&c.evidenceOperationStatus('reranking').phase==='idle'&&!denseMachine.pending()&&!denseMachine.owns(owner)
        &&denseUi.snapshot(owner).phase==='idle'&&denseUi.operationStatus().phase==='idle'&&!denseUi.occupied()
        &&!c.control('rebuild').ok;
      if(!closed)observations.push('PARTIAL_TERMINAL_STATE');
      replies.push(c.generationConfirmed(g,'synthetic').then(()=>true,()=>false),
        c.rerankConfirmed(r,'synthetic','fixture').then(()=>true,()=>false),
        c.search(uiRequest('REQ-LIFE-1',1)).then(v=>v.ok),c.open(0).then(v=>v.ok),
        nav.open(lexical.value.hits[0]!).then(()=>true,()=>false),
        p.denseApi.request(submit).then(v=>v.ok),
        p.denseApi.request({apiVersion:1,operation:'status',operationId}).then(v=>v.ok));
      p.onunload(); // terminal teardown must be reentrantly idempotent
    };
    denseMachine.subscribe(()=>{throwing++;throw Error('synthetic terminal observer failure');});
    denseMachine.subscribe(()=>observe('D8'));denseUi.subscribe(()=>observe('dense'));
    c.subscribe(()=>observe('lexical'));c.subscribeEvidence(()=>{evidenceNotifications++;});
    Object.assign(p,{resultModal:{close:()=>observe('modal')}});
    Object.assign(p.app.workspace,{detachLeavesOfType:()=>observe('detach')});
    p.onunload();p.onunload();
    assert.deepEqual([...new Set(observations)].sort(),['D8','dense','detach','lexical','modal']);
    assert.equal(throwing,1);assert.equal(evidenceNotifications,0);
    assert.ok((await Promise.all(replies)).every(v=>v===false));
    assert.equal(dispatches,0);assert.equal(reads,0);assert.equal(navReads,0);
  }finally{await f.cleanup();}
});

test('B-R2-LIFE-14: abort callbacks of both active evidence roles see sealed sibling authorities',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const {denseUi,denseMachine}=p as unknown as {denseUi:DenseUiController;denseMachine:import('../plugin/src/ai/dense-machine').DenseMachine};
  const gate=deferredDrain(),entered=deferredDrain();
  let reads=0,http=0;
  const server=createServer((_req,res)=>{http++;res.writeHead(500);res.end();});
  const observations:boolean[]=[],newReplies:Promise<boolean>[]=[];
  const active:Promise<void>[]=[];
  try{
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');
    const cfg={...reloadFixtureConfig,origin:'http://127.0.0.1:'+addr.port};
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    await p.patchSettings(s=>{s.ai.generation=cfg;s.ai.reranking=cfg;s.ai.embedding=cfg;});
    const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof cfg,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
    profiles.rerankProfiles.installSyntheticFixture(cfg,profiles.rerankPort.scopeId(),'terminal-active-fixture');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const g=c.prepareGeneration('fixture'),r=c.prepareRerank();
    Object.assign(p,{verifyAiEvidence:async()=>{reads++;if(reads===2)entered.release();await gate.promise;}});
    active.push(c.generationConfirmed(g,'synthetic'),c.rerankConfirmed(r,'synthetic','fixture'));
    await navigationWatchdog(entered.promise);
    const authority=c as unknown as {activeEvidence:Record<'generation'|'reranking',{abort:AbortController}>};
    for(const role of ['generation','reranking'] as const){
      authority.activeEvidence[role].abort.signal.addEventListener('abort',()=>{
        observations.push(c.sharedAuthorityTransition()&&c.snapshot().response===null
          &&c.evidenceOperationStatus('generation').phase==='idle'&&c.evidenceOperationStatus('reranking').phase==='idle'
          &&denseUi.isDisposed()&&!denseMachine.pending());
        newReplies.push(c.search(uiRequest('late',1)).then(v=>v.ok));
      },{once:true});
    }
    p.onunload();gate.release();await navigationWatchdog(Promise.all(active));
    assert.deepEqual(observations,[true,true]);assert.deepEqual(await Promise.all(newReplies),[false,false]);
    assert.equal(reads,2);assert.equal(http,0);
  }finally{
    gate.release();await Promise.allSettled(active);await f.cleanup();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

// A synchronous abort callback is a publication boundary even when the
// operation which caused it is not itself an unload.
for (const role of ['generation','reranking'] as const) {
  for (const action of ['search','cancel','invalidate','control','settings'] as const) {
    test(`B-R2-LIFE-15: ${role} abort during ${action} cannot reopen terminal state`,async()=>{
      const f=await fixture(),p=f.plugin,c=p.searchController;
      const active:Promise<void>[]=[];
      let callbacks=0,dispatches=0,saves=0;
      try {
        await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
        await p.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.reranking=reloadFixtureConfig;});
        const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof reloadFixtureConfig,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
        profiles.rerankProfiles.installSyntheticFixture(reloadFixtureConfig,profiles.rerankPort.scopeId(),'abort-reset-fixture');
        assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
        const g=c.prepareGeneration('fixture'),r=c.prepareRerank();
        Object.assign(p,{verifyAiEvidence:async()=>{throw Error('synthetic stop before HTTP');}});
        active.push(role==='generation'?c.generationConfirmed(g,'synthetic'):c.rerankConfirmed(r,'synthetic','fixture'));
        const internals=c as unknown as {activeEvidence:Record<typeof role,{abort:AbortController}>;pending?:unknown};
        const engine=p.standalone!,search=engine.search.bind(engine),save=p.saveData.bind(p);
        Object.assign(engine,{search:(input:SearchRequest)=>{dispatches++;return search(input);}});
        Object.assign(p,{saveData:(value:unknown)=>{saves++;return save(value);}});
        internals.activeEvidence[role].abort.signal.addEventListener('abort',()=>{callbacks++;p.onunload();},{once:true});
        if(action==='search'){
          const result=await navigationWatchdog(c.search(uiRequest('REQ-LIFE-1',1)));
          assert.ok(!result.ok&&result.error==='SUPERSEDED');
        }else if(action==='cancel'){
          if(role==='generation')c.cancelGeneration();else c.cancelRerank();
        }else if(action==='invalidate'){c.invalidate();}
        else if(action==='control'){assert.ok(!c.control('rebuild').ok);}
        else {await navigationWatchdog(p.patchSettings(s=>{s.ai.generation={state:'disabled'};}));}
        await navigationWatchdog(Promise.all(active));
        assert.equal(callbacks,1);assert.equal(c.snapshot().phase,'idle');
        assert.equal(c.snapshot().response,null);assert.equal(internals.pending,undefined);
        assert.equal(c.sharedAuthorityTransition(),true);
        assert.equal(c.isEvidencePreviewCurrent('generation',g.sequence),false);
        assert.equal(c.isEvidencePreviewCurrent('reranking',r.sequence),false);
        assert.equal(dispatches,0);assert.equal(saves,0);
      }finally{await Promise.allSettled(active);await f.cleanup();}
    });
  }
  test(`B-R2-LIFE-15: nested lexical search during ${role} abort wins without premature dispatch`,async()=>{
    const f=await fixture(),p=f.plugin,c=p.searchController;
    let operation:Promise<void>|undefined,nested:ReturnType<typeof c.search>|undefined;
    let dispatches=0,inside=0,closed=false,otherCurrent=true,controlOk=true;
    try {
      await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
      await p.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.reranking=reloadFixtureConfig;});
      const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof reloadFixtureConfig,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
      profiles.rerankProfiles.installSyntheticFixture(reloadFixtureConfig,profiles.rerankPort.scopeId(),'nested-abort-fixture');
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
      const g=c.prepareGeneration('fixture'),r=c.prepareRerank();
      Object.assign(p,{verifyAiEvidence:async()=>{throw Error('synthetic stop before HTTP');}});
      operation=role==='generation'?c.generationConfirmed(g,'synthetic'):c.rerankConfirmed(r,'synthetic','fixture');
      const engine=p.standalone!,search=engine.search.bind(engine);
      Object.assign(engine,{search:(input:SearchRequest)=>{dispatches++;return search(input);}});
      const internals=c as unknown as {activeEvidence:Record<typeof role,{abort:AbortController}>};
      internals.activeEvidence[role].abort.signal.addEventListener('abort',()=>{
        closed=c.sharedAuthorityTransition();
        otherCurrent=c.isEvidencePreviewCurrent(role==='generation'?'reranking':'generation',role==='generation'?r.sequence:g.sequence);
        controlOk=c.control('rebuild').ok;
        nested=c.search(uiRequest('Synthetic',1));inside=dispatches;
      },{once:true});
      const outer=await navigationWatchdog(c.search(uiRequest('REQ-LIFE-1',1)));
      assert.ok(!outer.ok&&outer.error==='SUPERSEDED');
      assert.ok(nested);const winner=await navigationWatchdog(nested);assert.ok(winner.ok);
      assert.equal(closed,true);assert.equal(otherCurrent,false);assert.equal(controlOk,false);
      assert.equal(inside,0);assert.equal(dispatches,1);assert.equal(c.snapshot().phase,'results');
      await navigationWatchdog(operation);
    }finally{await operation;await f.cleanup();}
  });
}

// Exercise the production wiring with a real source-backed preview. The completed
// result uses a controlled host response; no inference or HTTP is required.
for (const role of ['generation','reranking'] as const) {
  for (const phase of ['preview','complete'] as const) {
    test(`B-R2-LIFE-16: ${role} shared abort revokes ${phase} and D8 ownership before callback`,async()=>{
      const f=await fixture(),p=f.plugin,c=p.searchController;
      const {denseUi,denseMachine}=p as unknown as {denseUi:DenseUiController;denseMachine:import('../plugin/src/ai/dense-machine').DenseMachine};
      const file=Object.assign(new Empty(),{path:'fixture.md'}),owner=Symbol('life16');
      Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
      let active:Promise<void>|undefined;
      const replies:Promise<unknown>[]=[];
      const observations:boolean[]=[];
      try{
        await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
        await p.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.reranking=reloadFixtureConfig;s.ai.embedding=reloadFixtureConfig;});
        const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof reloadFixtureConfig,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
        profiles.rerankProfiles.installSyntheticFixture(reloadFixtureConfig,profiles.rerankPort.scopeId(),'life16-fixture');
        const lexical=await c.search(uiRequest('REQ-LIFE-1',1));assert.ok(lexical.ok&&lexical.value.hits.length);
        const space:EmbeddingSpace={...reloadFixtureConfig.identity,dimension:3,normalization:'unit-l2',serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
        const staged=await p.denseApi.request({apiVersion:1,operation:'submit',request:{protocolVersion:2,requestId:'life16-d8',query:'REQ-LIFE-1',requestedMode:'dense',matchMode:'terms',scope:['fixture.md'],limit:1},space});
        assert.ok(staged.ok&&staged.value&&'operationId' in staged.value);
        const operationId=staged.value.operationId;
        const rendered:string[]=[];const off=denseUi.subscribe(()=>rendered.push(denseUi.snapshot(owner).phase));
        await denseMachine.review(owner);
        const preview=denseUi.snapshot(owner);assert.ok(preview.phase==='preview'&&preview.preview.evidence.length);
        if(phase==='complete'){
          const host=(p as unknown as {denseHost:ApiDenseHost}).denseHost;
          const evidence=lexical.value.hits[0]!;
          const result:import('../plugin/src/ai/dense-retrieval').ApiRetrievalResult={version:1,requestedMode:'dense',executedMode:'dense',status:'ok',error:null,indexGenerationId:'fixture-dense',lexicalGenerationId:lexical.value.indexGenerationId,hits:[{evidence,rank:1,denseRank:1,denseSimilarity:1,lexicalRank:null,lexicalScore:null,rrfScore:null}],legs:{dense:{status:'ready',candidateCount:1},lexical:{status:'unavailable',candidateCount:0}}};
          Object.assign(host,{confirm:async()=>result});
          await denseUi.confirm(owner,preview.preview.nonce,'synthetic','fixture');
        }
        assert.equal(denseUi.snapshot(owner).phase,phase);assert.equal(rendered.at(-1),phase);
        assert.equal(denseMachine.owns(owner),true);
        const start=()=>role==='generation'?c.generationConfirmed(c.prepareGeneration('fixture'),'synthetic'):c.rerankConfirmed(c.prepareRerank(),'synthetic','fixture');
        Object.assign(p,{verifyAiEvidence:async()=>{throw Error('synthetic stop before HTTP');}});
        const internals=c as unknown as {activeEvidence:Record<typeof role,{abort:AbortController}>};
        const visible=()=>denseUi.owns(owner)&&denseMachine.owns(owner)&&denseUi.snapshot(owner).phase===phase;
        active=start();let localVisible=false;
        internals.activeEvidence[role].abort.signal.addEventListener('abort',()=>{localVisible=visible();},{once:true});
        if(role==='generation')c.cancelGeneration();else c.cancelRerank();
        await active;assert.equal(localVisible,true);assert.equal(visible(),true);
        active=start();
        const observe=()=>{
          observations.push(c.sharedAuthorityTransition()&&c.snapshot().response===null&&denseUi.snapshot(owner).phase==='idle'
            &&denseUi.metadata(owner).phase==='idle'&&denseUi.operationStatus().phase==='idle'&&!denseUi.owns(owner)&&!denseUi.occupied()
            &&!denseMachine.owns(owner)&&!denseMachine.pending());
          replies.push(p.denseApi.request({apiVersion:1,operation:'status',operationId}),p.denseApi.request({apiVersion:1,operation:'result',operationId}));
        };
        internals.activeEvidence[role].abort.signal.addEventListener('abort',observe,{once:true});
        const machineSlot=(denseMachine as unknown as {slot:{abort:AbortController}}).slot;
        machineSlot.abort.signal.addEventListener('abort',observe,{once:true});
        assert.equal((await navigationWatchdog(c.search(uiRequest('REQ-LIFE-1',1)))).ok,true);
        await active;off();
        assert.deepEqual(observations,[true,true]);
        assert.deepEqual(await Promise.all(replies),Array.from({length:4},()=>({apiVersion:1,ok:false,error:'INVALID_OPERATION'})));
        assert.equal(denseUi.snapshot(owner).phase,'idle');
        assert.equal(denseMachine.owns(owner),false);
      }finally{await active;await f.cleanup();}
    });
  }
}

test('B-R2-LIFE-16: source event dense abort cannot expose lexical evidence or old ownership',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const {denseUi,denseMachine}=p as unknown as {denseUi:DenseUiController;denseMachine:import('../plugin/src/ai/dense-machine').DenseMachine};
  const owner=Symbol('source-event'),file=Object.assign(new Empty(),{path:'fixture.md'});
  const events=new Map<string,(changed:{path:string},oldPath?:string)=>void>();
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null,
    on:(name:string,callback:(changed:{path:string},oldPath?:string)=>void)=>{events.set(name,callback);return {};}});
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    await p.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.embedding=reloadFixtureConfig;});
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const preview=c.prepareGeneration('fixture');
    const space:EmbeddingSpace={...reloadFixtureConfig.identity,dimension:3,normalization:'unit-l2',serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
    const staged=await p.denseApi.request({apiVersion:1,operation:'submit',request:{protocolVersion:2,requestId:'life16-source',query:'REQ-LIFE-1',requestedMode:'dense',matchMode:'terms',scope:['fixture.md'],limit:1},space});
    assert.ok(staged.ok&&staged.value&&'operationId' in staged.value);
    await denseMachine.review(owner);assert.equal(denseUi.snapshot(owner).phase,'preview');
    const dense=(p as unknown as {denseHost:{abort:AbortController}}).denseHost;
    let observed=false,callbacks=0;
    dense.abort.signal.addEventListener('abort',()=>{callbacks++;observed=c.sharedAuthorityTransition()&&c.snapshot().response===null
      &&!c.isEvidencePreviewCurrent('generation',preview.sequence)&&!denseUi.owns(owner)&&!denseMachine.owns(owner)&&denseUi.snapshot(owner).phase==='idle';},{once:true});
    events.get('modify')!(file);
    assert.equal(callbacks,1);assert.equal(observed,true);
    assert.equal(denseUi.snapshot(owner).phase,'idle');
    await p.standalone!.whenIdle();assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
  }finally{await f.cleanup();}
});

const sourceRetirementLabels=['lexical:new.md','lexical:fixture.md','dense:new.md,fixture.md',
  'ingestion:new.md','retrieval:new.md','ingestion:fixture.md','retrieval:fixture.md'] as const;
for(const label of sourceRetirementLabels) for(const afterEffect of [false,true]){
  test('LIFE-17 source transaction: '+label+' fault '+(afterEffect?'after':'before')+' side effect',async()=>{
    const f=await fixture(),p=f.plugin,c=p.searchController;
    const events=new Map<string,(changed:{path:string},oldPath?:string)=>void>();
    const file=Object.assign(new Empty(),{path:'fixture.md'});
    Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null,
      on:(name:string,callback:(changed:{path:string},oldPath?:string)=>void)=>{events.set(name,callback);return {};}});
    const calls:string[]=[],observations:boolean[]=[],nested:ReturnType<typeof c.search>[]=[];
    let fault=true,inside=false;
    try{
      await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
      await p.patchSettings(s=>{s.ai.generation=reloadFixtureConfig;s.ai.embedding=reloadFixtureConfig;});
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
      const preview=c.prepareGeneration('fixture');
      const {denseHost,denseUi}=p as unknown as {denseHost:ApiDenseHost;denseUi:DenseUiController};
      const owner=Symbol('retirement');
      const space:EmbeddingSpace={...reloadFixtureConfig.identity,dimension:3,normalization:'unit-l2',
        serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
      await denseUi.prepare(owner,{kind:'rebuild',paths:['fixture.md'],space});
      assert.equal(denseUi.snapshot(owner).phase,'preview');
      const epoch=c.sourceAuthorityRevision();
      const wrap=(name:string,effect:()=>void):void=>{
        if(name==='dense:'){effect();return;} // generic host retirement is not a source-path obligation
        calls.push(name);
        observations.push(c.sharedAuthorityTransition()&&!c.sourceAuthorityCurrent(epoch)
          &&c.snapshot().response===null&&!c.isEvidencePreviewCurrent('generation',preview.sequence)&&!denseUi.owns(owner));
        if(name===label&&fault){
          if(afterEffect)effect();
          if(!inside){
            inside=true;
            nested.push(c.search(uiRequest('nested',1)));
            assert.equal(c.control('rebuild').ok,false);
            c.invalidate();
            inside=false;
          }
          throw Error('synthetic retirement failure');
        }
        effect();
      };
      const engine=p.standalone!,changed=engine.changed.bind(engine),dense=denseHost.invalidateSources.bind(denseHost);
      const ingest=p.advancedIngestion.invalidate.bind(p.advancedIngestion),retrieve=p.advancedRetrieval.invalidate.bind(p.advancedRetrieval);
      engine.changed=(path?:string)=>wrap('lexical:'+path,()=>changed(path));
      denseHost.invalidateSources=paths=>wrap('dense:'+paths.join(','),()=>dense(paths));
      p.advancedIngestion.invalidate=path=>wrap('ingestion:'+path,()=>ingest(path));
      p.advancedRetrieval.invalidate=path=>wrap('retrieval:'+path,()=>retrieve(path));
      events.get('rename')!({path:'new.md'},'fixture.md');
      assert.deepEqual(calls,sourceRetirementLabels);
      assert.ok(observations.every(Boolean));
      assert.equal(c.sharedAuthorityTransition(),true);
      assert.equal(c.snapshot().phase,'error');
      assert.equal((await navigationWatchdog(nested[0]!)).ok,false);
      assert.equal((await c.search(uiRequest('denied',1))).ok,false);
      c.invalidate();assert.equal(c.snapshot().phase,'error');
      await assert.rejects(p.patchSettings(s=>{s.topK=2;}),/INTERNAL_FAILURE/);
      assert.deepEqual(calls,sourceRetirementLabels);
      assert.equal(c.control('rebuild').ok,false);
      assert.deepEqual(calls,[...sourceRetirementLabels,label]);
      fault=false;
      assert.equal(c.control('rebuild').ok,true);
      assert.deepEqual(calls.slice(0,sourceRetirementLabels.length+2),[...sourceRetirementLabels,label,label]);
      assert.equal(c.sharedAuthorityTransition(),false);
      assert.equal(c.sourceAuthorityCurrent(epoch),false);
      assert.equal(c.sourceAuthorityCurrent(c.sourceAuthorityRevision()),true);
      assert.equal(c.isEvidencePreviewCurrent('generation',preview.sequence),false);
      await engine.whenIdle();
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    }finally{fault=false;await f.cleanup();}
  });
}

test('LIFE-17 nested source event retains multiple failed obligations; terminal unload seals before callbacks',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const events=new Map<string,(changed:{path:string},oldPath?:string)=>void>();
  Object.assign(p.app.vault,{on:(name:string,callback:(changed:{path:string},oldPath?:string)=>void)=>{events.set(name,callback);return {};}});
  const calls:string[]=[];let nest=true,fail=true;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const engine=p.standalone!,original=engine.changed.bind(engine);
    engine.changed=path=>{
      calls.push(String(path));
      assert.equal(c.sharedAuthorityTransition(),true);
      if(nest){nest=false;events.get('modify')!({path:'nested.md'});}
      if(fail&&(path==='new.md'||path==='nested.md'))throw Error('synthetic');
      original(path);
    };
    events.get('rename')!({path:'new.md'},'fixture.md');
    assert.deepEqual(calls,['new.md','fixture.md','nested.md']);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal(c.control('rebuild').ok,false);
    assert.deepEqual(calls,['new.md','fixture.md','nested.md','new.md','nested.md']);
    fail=false;
    engine.changed=path=>{calls.push(String(path));p.onunload();};
    assert.equal(c.control('rebuild').ok,false);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.search(uiRequest('terminal',1))).ok,false);
    assert.equal(c.sourceAuthorityCurrent(c.sourceAuthorityRevision()),false);
    assert.deepEqual(calls,['new.md','fixture.md','nested.md','new.md','nested.md','new.md']);
  }finally{await f.cleanup();}
});

for(const failedRole of ['reranking','generation'] as const)
for(const afterSignal of [false,true])
for(const supersession of [false,true])
test('LIFE-17 shared retirement retains failed evidence abort and attempts independent sibling: '+failedRole+'/'+afterSignal+'/'+supersession,async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const gate=deferredDrain(),entered=deferredDrain();
  let reads=0,http=0,fault=true;
  const calls:string[]=[],active:Promise<void>[]=[];
  const server=createServer((_req,res)=>{http++;res.writeHead(500);res.end();});
  try{
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');
    const cfg={...reloadFixtureConfig,origin:'http://127.0.0.1:'+addr.port};
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    await p.patchSettings(s=>{s.ai.generation=cfg;s.ai.reranking=cfg;});
    const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof cfg,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
    profiles.rerankProfiles.installSyntheticFixture(cfg,profiles.rerankPort.scopeId(),'shared-abort-fault');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const g=c.prepareGeneration('fixture'),r=c.prepareRerank();
    Object.assign(p,{verifyAiEvidence:async()=>{if(++reads===2)entered.release();await gate.promise;}});
    active.push(c.generationConfirmed(g,'synthetic'),c.rerankConfirmed(r,'synthetic','fixture'));
    await navigationWatchdog(entered.promise);
    const {activeEvidence}=c as unknown as {activeEvidence:Record<'generation'|'reranking',{abort:AbortController}>};
    for(const role of ['reranking','generation'] as const){
      const owner=activeEvidence[role].abort,original=owner.abort.bind(owner);
      owner.abort=()=>{
        calls.push(role);
        assert.equal(c.sharedAuthorityTransition(),true);
        assert.equal(c.snapshot().response,null);
        assert.equal(c.isEvidencePreviewCurrent('generation',g.sequence),false);
        assert.equal(c.isEvidencePreviewCurrent('reranking',r.sequence),false);
        if(role===failedRole&&fault){
          if(afterSignal)original();
          throw Error('synthetic abort retirement fault');
        }
        original();
      };
    }
    const owner=activeEvidence[failedRole].abort;
    const pins=()=> (c as unknown as {retirement:{obligations:{owner?:AbortController;failed?:boolean}[]}}).retirement.obligations;
    if(supersession){
      const basic=await c.search(uiRequest('REQ-LIFE-1',1));assert.ok(basic.ok&&basic.value.status==='ok'&&basic.value.hits.length>0);
    }else{
      c.invalidate();assert.equal(c.snapshot().phase,'idle');
    }
    assert.deepEqual(calls,['reranking','generation']);
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal(c.status().status,'ready');
    const basic=await c.search(uiRequest('REQ-LIFE-1',1));
    assert.ok(basic.ok&&basic.value.status==='ok'&&basic.value.hits.length>0);
    assert.deepEqual(calls,['reranking','generation']);
    const pin=pins().find(item=>item.owner===owner);
    assert.ok(pin?.failed);assert.equal(owner.signal.aborted,afterSignal);
    assert.equal(c.evidenceOperationStatus(failedRole).phase,'failed');
    gate.release();await navigationWatchdog(Promise.all(active));assert.equal(http,0);
    assert.ok(pins().includes(pin));
    assert.throws(()=>failedRole==='generation'?c.prepareGeneration('fixture'):c.prepareRerank(),/NOT_READY/);
    assert.equal(c.control('rebuild').ok,false);
    assert.deepEqual(calls,['reranking','generation',failedRole]);
    fault=false;assert.equal(c.control('rebuild').ok,true);
    assert.deepEqual(calls,['reranking','generation',failedRole,failedRole]);
    assert.ok(!pins().includes(pin));
    await p.standalone!.whenIdle();
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
  }finally{
    fault=false;gate.release();await Promise.allSettled(active);await f.cleanup();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

for(const failedPath of ['new.md','fixture.md'])test('LIFE-17 dense store retirement attempts both paths despite '+failedPath+' fault',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const events=new Map<string,(changed:{path:string},oldPath?:string)=>void>();
  Object.assign(p.app.vault,{on:(name:string,callback:(changed:{path:string},oldPath?:string)=>void)=>{events.set(name,callback);return {};}});
  const calls:string[]=[];let fault=true;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const host=(p as unknown as {denseHost:{store?:{revoke(path:string):void}}}).denseHost;
    const previous=host.store;
    host.store={revoke(path){
      calls.push(path);assert.equal(c.sharedAuthorityTransition(),true);
      if(fault&&path===failedPath)throw Error('synthetic store retirement failure');
    }};
    try{
      events.get('rename')!({path:'new.md'},'fixture.md');
      assert.deepEqual(calls,['new.md','fixture.md']);
      assert.equal(c.sharedAuthorityTransition(),true);
      assert.equal(c.status().status,'failed');
      assert.equal((await c.search(uiRequest('denied',1))).ok,false);
      fault=false;assert.equal(c.control('rebuild').ok,true);
      assert.deepEqual(calls,['new.md','fixture.md','new.md','fixture.md']);
      assert.equal(c.sharedAuthorityTransition(),false);
    }finally{host.store=previous;}
  }finally{await f.cleanup();}
});

for(const role of ['reranking','generation'] as const)
for(const afterSignal of [false,true])
test('systemic role-local failed abort preserves independent role and Basic: '+role+'/'+afterSignal,async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const gate=deferredDrain(),entered=deferredDrain();
  let http=0;
  const server=createServer((_req,res)=>{http++;res.writeHead(500);res.end();});
  let active:Promise<void>|undefined,fault=true,attempts=0;
  try{
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');
    const cfg={...reloadFixtureConfig,origin:'http://127.0.0.1:'+addr.port};
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    await p.patchSettings(s=>{s.ai.generation=cfg;s.ai.reranking=cfg;});
    const profiles=c as unknown as {rerankProfiles:{installSyntheticFixture(config:typeof cfg,scopeId:string,fixtureId:string):unknown};rerankPort:{scopeId():string}};
    profiles.rerankProfiles.installSyntheticFixture(cfg,profiles.rerankPort.scopeId(),'local-abort-fault');
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    const generation=c.prepareGeneration('fixture'),reranking=c.prepareRerank();
    const other=role==='generation'?'reranking':'generation',otherPreview=role==='generation'?reranking:generation;
    const cancel=()=>role==='generation'?c.cancelGeneration():c.cancelRerank();
    Object.assign(p,{verifyAiEvidence:async()=>{entered.release();await gate.promise;}});
    active=role==='generation'?c.generationConfirmed(generation,'synthetic'):c.rerankConfirmed(reranking,'synthetic','fixture');
    await navigationWatchdog(entered.promise);
    const {activeEvidence}=c as unknown as {activeEvidence:Record<typeof role,{abort:AbortController}>};
    const owner=activeEvidence[role].abort,original=owner.abort.bind(owner);
    owner.abort=()=>{
      attempts++;
      assert.equal(c.sharedAuthorityTransition(),false);
      if(fault){if(afterSignal)original();cancel();throw Error('synthetic role-local abort fault');}
      original();
    };
    cancel();assert.equal(attempts,1);
    assert.equal(c.isEvidencePreviewCurrent(other,otherPreview.sequence),true);
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal(c.evidenceOperationStatus(role).phase,'failed');
    const pins=()=> (c as unknown as {retirement:{obligations:{owner?:AbortController;failed?:boolean}[]}}).retirement.obligations;
    const pin=pins().find(item=>item.owner===owner);
    assert.ok(pin?.failed);assert.equal(owner.signal.aborted,afterSignal);
    const basic=await c.search(uiRequest('REQ-LIFE-1',1));
    assert.ok(basic.ok&&basic.value.status==='ok'&&basic.value.hits.length>0);
    gate.release();await navigationWatchdog(active);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    assert.equal(attempts,1);assert.equal(http,0);assert.ok(pins().includes(pin));
    assert.throws(()=>role==='generation'?c.prepareGeneration('fixture'):c.prepareRerank(),/NOT_READY/);
    cancel();assert.equal(attempts,2);
    fault=false;cancel();assert.equal(attempts,3);
    assert.ok(role==='generation'?c.prepareGeneration('fixture'):c.prepareRerank());
  }finally{
    fault=false;gate.release();await active?.catch(()=>{});await f.cleanup();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

for(const failed of [false,true])
test('systemic Advanced asynchronous source drain fences shared admission and reload: '+failed,async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController,gate=deferredDrain();
  const events=new Map<string,(file:{path:string})=>void>();
  Object.assign(p.app.vault,{on:(name:string,cb:(file:{path:string})=>void)=>{events.set(name,cb);return {};}});
  let replacement:InstanceType<typeof PluginClass>|undefined;
  const ingestion=p.advancedIngestion;
  const stop=ingestion.runner.stop.bind(ingestion.runner);
  const internals=ingestion as unknown as {active?:Promise<void>;activePath?:string;controller?:AbortController};
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    await p.patchSettings(enableLegacy);
    internals.active=gate.promise;internals.activePath='fixture.md';internals.controller=new AbortController();
    let attempts=0;
    ingestion.runner.stop=()=>{attempts++;return gate.promise;};
    events.get('modify')!({path:'fixture.md'});
    assert.equal(attempts,1);assert.equal(internals.controller.signal.aborted,true);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    assert.equal(c.control('rebuild').ok,false);
    if(failed)gate.reject(Error('synthetic process drain failed'));else gate.release();
    await gate.promise.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));
    internals.active=undefined;internals.activePath=undefined;
    ingestion.runner.stop=stop;
    if(!failed){
      assert.equal(c.sharedAuthorityTransition(),false);
      await p.standalone!.whenIdle();
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    }else{
      assert.equal(c.sharedAuthorityTransition(),true);
      assert.equal(c.control('rebuild').ok,false);
      p.onunload();replacement=replacementPlugin(f);
      await replacement.onload();f.layout();
      await (replacement as unknown as {initializing:Promise<void>}).initializing;
      await replacement.standalone!.whenIdle();
      assert.equal((await replacement.searchController.search(uiRequest('REQ-LIFE-1',1))).ok,true);
      let calls=0;replacement.advancedRetrieval.search=async()=>{calls++;throw Error('unexpected admission');};
      await assert.rejects(replacement.searchAdvanced(legacyQuery),/MODEL_UNAVAILABLE/);
      assert.equal(calls,0);
    }
  }finally{
    gate.release();internals.active=undefined;ingestion.runner.stop=stop;
    replacement?.onunload();await f.cleanup();
  }
});

test('systemic unload attempts both Advanced manager drains after rejection',async()=>{
  const f=await fixture(),p=f.plugin;
  try{
    await p.onload();f.layout();await f.internal.initializing;
    const calls:string[]=[];
    p.advancedRetrieval.releaseStorage=async()=>{calls.push('retrieval');throw Error('synthetic');};
    p.advancedIngestion.stop=async()=>{calls.push('ingestion');};
    await assert.rejects((p as unknown as {stopIngestion():Promise<void>}).stopIngestion(),/ADVANCED_UNAVAILABLE/);
    assert.deepEqual(calls,['retrieval','ingestion']);
  }finally{await f.cleanup();}
});

test('systemic standalone shutdown attempts writer drain after navigation disposal throws',async()=>{
  const f=await fixture(),p=f.plugin;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const navigator=(p as unknown as {navigator:SourceNavigator<unknown>}).navigator;
    const original=navigator.dispose.bind(navigator);
    navigator.dispose=()=>{original();throw Error('synthetic');};
    await assert.rejects((p as unknown as {stopStandalone():Promise<void>}).stopStandalone(),/INTERNAL_FAILURE/);
    assert.equal(p.standalone,undefined);
    assert.equal(SyntheticWorker.instances[0]!.terminated,true);
  }finally{await f.cleanup();}
});

test('systemic Dense retirement retries the original store after replacement',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const events=new Map<string,(file:{path:string},old?:string)=>void>();
  Object.assign(p.app.vault,{on:(name:string,cb:(file:{path:string},old?:string)=>void)=>{events.set(name,cb);return {};}});
  let fault=true;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const host=(p as unknown as {denseHost:{store?:{revoke(path:string):void}}}).denseHost;
    const previous=host.store,calls:string[]=[];
    host.store={revoke(path){calls.push('old:'+path);if(fault)throw Error('synthetic retirement failure');}};
    try{
      events.get('rename')!({path:'new.md'},'fixture.md');
      assert.equal(c.sharedAuthorityTransition(),true);
      host.store={revoke(path){calls.push('replacement:'+path);}};
      fault=false;assert.equal(c.control('rebuild').ok,true);
      assert.deepEqual(calls,['old:new.md','old:fixture.md','old:new.md','old:fixture.md']);
      assert.equal(c.sharedAuthorityTransition(),false);
    }finally{host.store=previous;}
  }finally{fault=false;await f.cleanup();}
});

test('systemic source retirement fault during persisted settings change preserves durable preferences and runtime fence',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const events=new Map<string,(file:{path:string})=>void>();
  Object.assign(p.app.vault,{on:(name:string,cb:(file:{path:string})=>void)=>{events.set(name,cb);return {};}});
  let fault=true;
  const save=p.saveData.bind(p);
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const engine=p.standalone!,changed=engine.changed.bind(engine);
    engine.changed=path=>{if(fault)throw Error('synthetic source fault');changed(path);};
    Object.assign(p,{saveData:async(v:unknown)=>{await save(v);events.get('modify')!({path:'fixture.md'});}});
    await assert.rejects(p.patchSettings(s=>{s.enabled=false;}),/INTERNAL_FAILURE/);
    assert.equal(p.settings.enabled,false);
    assert.equal((p as unknown as {saved:{enabled:boolean}}).saved.enabled,false);
    assert.equal(p.standalone,engine,'must not transfer owner while source retirement is unresolved');
    assert.equal(c.sharedAuthorityTransition(),true);
    Object.assign(p,{saveData:save});
    fault=false;
    // Recovery of the old obligation is not a successful settings/control
    // operation. Reapply the committed settings explicitly after it clears.
    assert.equal(c.control('rebuild').ok,false);
    assert.equal(c.sourceAuthorityCurrent(c.sourceAuthorityRevision()),true);
    assert.equal(c.sharedAuthorityTransition(),true);
    await p.updateSettings(structuredClone(p.settings));
    assert.equal(p.standalone,undefined);
    assert.equal(c.sharedAuthorityTransition(),false);
    assert.equal(SyntheticWorker.instances[0]!.terminated,true);
  }finally{fault=false;Object.assign(p,{saveData:save});await f.cleanup();}
});

test('systemic source event nested in generic trusted hook retains failed source obligation',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const events=new Map<string,(file:{path:string})=>void>();
  Object.assign(p.app.vault,{on:(name:string,cb:(file:{path:string})=>void)=>{events.set(name,cb);return {};}});
  let fault=true,trigger=true,attempts=0;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const engine=p.standalone!,changed=engine.changed.bind(engine);
    engine.changed=path=>{if(path==='fixture.md'){attempts++;if(fault)throw Error('synthetic nested source fault');}changed(path);};
    const nav=(p as unknown as {navigator:SourceNavigator<unknown>}).navigator,original=nav.invalidate.bind(nav);
    nav.invalidate=()=>{
      original();
      if(trigger){trigger=false;events.get('modify')!({path:'fixture.md'});}
    };
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    assert.equal(attempts,1);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal((await c.search(uiRequest('blocked',1))).ok,false);
    assert.equal(attempts,1);
    fault=false;assert.equal(c.control('rebuild').ok,true);
    assert.equal(attempts,2);assert.equal(c.sharedAuthorityTransition(),false);
    await engine.whenIdle();
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
  }finally{fault=false;await f.cleanup();}
});

test('systemic source ledger overflow is terminal-only and Basic reload reconciles original source',async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  let replacement:InstanceType<typeof PluginClass>|undefined;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
    await writeFile(join(f.vault,'fixture.md'),'# Synthetic\nREQ-LIFE-NEW: changed source.\n');
    let attempts=0;
    c.invalidateSource(Array.from({length:4097},()=>()=>{attempts++;}));
    assert.equal(attempts,4096);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal(c.control('rebuild').ok,false);
    assert.equal((await c.search(uiRequest('REQ-LIFE-NEW',1))).ok,false);
    p.onunload();replacement=replacementPlugin(f);
    await replacement.onload();f.layout();
    await (replacement as unknown as {initializing:Promise<void>}).initializing;
    await replacement.standalone!.whenIdle();
    const result=await replacement.searchController.search(uiRequest('REQ-LIFE-NEW',1));
    assert.ok(result.ok&&result.value.status==='ok');
    assert.equal(result.value.hits.length,1);
    assert.equal(result.value.hits[0]!.originalExcerpt,'REQ-LIFE-NEW: changed source.');
    assert.equal(c.sharedAuthorityTransition(),true);
  }finally{replacement?.onunload();await f.cleanup();}
});

type LifecycleTestOwner={opening?:Promise<void>;exactAuthorityActive():boolean;close():Promise<void>};
const nativeLifecycleOwner=(plugin:InstanceType<typeof PluginClass>)=>
  (plugin as unknown as {lifecycleOwner?:{owner:LifecycleTestOwner;key:string}}).lifecycleOwner;

/** Seed actual private durable state; only the Node host boundary is synthetic. */
async function lifecycleFixture(f:Awaited<ReturnType<typeof fixture>>) {
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  const events=new Map<string,(file:unknown,oldPath?:string)=>void>();
  Object.assign(f.plugin.app.vault,{on:(name:string,fn:(file:unknown,oldPath?:string)=>void)=>{events.set(name,fn);return {};},
    getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  await mkdir(join(f.root,'data'),{mode:0o700});
  const reader=await BoundedVaultReader.open(f.vault,()=>[file.path]);
  const proof=await reader.readLifecycleProof(file.path);
  const seed=await DurableLifecycleLedger.open({path:f.vault,rootId:reader.rootId},f.plugin.manifest.id);
  try{
    const initial=await seed.initializeEmptyEpoch();
    await seed.commit(initial.anchor.snapshotSha256,true,[{sourceId:file.path,state:'existing',origin:'baseline',originVersionId:proof.version.versionId,proof}]);
  }finally{await seed.close();}
  return {file,events,reader};
}

type LifecycleTestPlugin=InstanceType<typeof PluginClass>;

test('HS3 historical full-domain ledger cannot be activated by an empty native scope',async()=>{
  const f=await fixture();
  try{
    const {file,events,reader}=await lifecycleFixture(f);
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    assert.equal(nativeLifecycleOwner(f.plugin),undefined);
    const p=f.plugin as unknown as {sourceReader:BoundedVaultReader};
    await assert.rejects(p.sourceReader.completeMarkdownInventory(),/SEARCH_SCOPE/);
    const reopened=await DurableLifecycleLedger.open({path:f.vault,rootId:reader.rootId},f.plugin.manifest.id);
    try{assert.equal((await reopened.read())?.snapshot.baselineAdmitted,true);}finally{await reopened.close();}
    const revision=f.plugin.searchController.sourceAuthorityRevision();
    events.get('modify')!(file);
    assert.equal(f.plugin.searchController.sourceAuthorityCurrent(revision),false);
    await f.plugin.standalone!.whenIdle();
    const result=await f.plugin.searchController.search(uiRequest('REQ-LIFE-1',1));
    assert.ok(result.ok&&result.value.status==='ok'&&result.value.hits.length===1);
    assert.equal(nativeLifecycleOwner(f.plugin),undefined);
  }finally{await f.cleanup();}
});

test('HS3 historical prior ledger drain remains independent of Basic and cannot admit replacement',async()=>{
  const f=await fixture();let replacement:LifecycleTestPlugin|undefined;
  const barriers=(globalThis as unknown as Record<symbol,Map<string,Promise<void>>>)[Symbol.for('oks.policy.lifecycle-owner.close-barriers.v1')]!;
  const key=JSON.stringify([resolve(f.vault),f.plugin.manifest.id]);
  let release!:()=>void;const prior=new Promise<void>(resolve=>{release=resolve;});
  barriers.set(key,prior);
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.standalone!.status().status,'ready');
    assert.equal(nativeLifecycleOwner(f.plugin),undefined);
    f.plugin.onunload();
    replacement=replacementPlugin(f);await replacement.onload();f.layout();
    await (replacement as unknown as {initializing:Promise<void>}).initializing;
    await replacement.standalone!.whenIdle();
    assert.equal(replacement.standalone!.status().status,'ready');
    assert.equal(nativeLifecycleOwner(replacement),undefined);
    assert.equal(barriers.get(key),prior);
    release();await prior;
    assert.equal(nativeLifecycleOwner(replacement),undefined);
  }finally{release();barriers.delete(key);replacement?.onunload();await f.cleanup();}
});

test('HS3 native create, edit and rename remain searchable while legacy preview is denied before reading',async()=>{
  const f=await fixture();
  let file=Object.assign(new Empty(),{path:'fixture.md'});
  const events=new Map<string,(file:unknown,oldPath?:string)=>void>();
  Object.assign(f.plugin.app.vault,{on:(name:string,fn:(file:unknown,oldPath?:string)=>void)=>{events.set(name,fn);return {};},getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  Object.assign(f.plugin.app.metadataCache,{on:(name:string,fn:(file:unknown)=>void)=>{events.set('metadata:'+name,fn);return {};}});
  Object.assign(f.plugin.app.workspace,{getActiveFile:()=>file});
  const preview=(f.plugin as unknown as {previewNewMaterial(c:NewMaterialRuleConfig):Promise<NewMaterialDecision>}).previewNewMaterial.bind(f.plugin);
  const rules:NewMaterialRuleConfig={...defaultMarkingRules(),defaultAction:'set-private'};
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    const original=await readFile(join(f.vault,file.path));
    await assert.rejects(preview(rules),/SOURCE_REJECTED/);
    await f.plugin.patchSettings(s=>{s.markingRules=rules;});
    await f.plugin.standalone!.whenIdle();
    assert.deepEqual(f.plugin.settings.markingRules,rules);
    file=Object.assign(new Empty(),{path:'new-note.md'});
    await writeFile(join(f.vault,file.path),original);
    events.get('create')!(file);await f.plugin.standalone!.whenIdle();
    await assert.rejects(preview(rules),/SOURCE_REJECTED/);
    const modified=Buffer.concat([original,Buffer.from('\n# Modified synthetic')]);
    await writeFile(join(f.vault,file.path),modified);
    const revision=f.plugin.searchController.sourceAuthorityRevision();
    events.get('modify')!(file);await f.plugin.standalone!.whenIdle();
    assert.equal(f.plugin.searchController.sourceAuthorityCurrent(revision),false);
    await assert.rejects(preview(rules),/SOURCE_REJECTED/);
    events.get('metadata:changed')!(file);await f.plugin.standalone!.whenIdle();
    await assert.rejects(preview(rules),/SOURCE_REJECTED/);
    const oldPath=file.path;
    await rename(join(f.vault,oldPath),join(f.vault,'renamed-note.md'));file.path='renamed-note.md';
    events.get('rename')!(file,oldPath);await f.plugin.standalone!.whenIdle();
    await assert.rejects(preview(rules),/SOURCE_REJECTED/);
    events.get('rename')!(file,'unknown.md');await f.plugin.standalone!.whenIdle();
    await assert.rejects(preview(rules),/SOURCE_REJECTED/);
    assert.deepEqual(await readFile(join(f.vault,file.path)),modified);
    f.plugin.onunload();await assert.rejects(preview(rules),/SOURCE_REJECTED/);
  }finally{await f.cleanup();}
});

async function verifyNativeChatRetirement(
  f: Awaited<ReturnType<typeof fixture>>,
  view: { contentEl: TestElement; onClose(): Promise<void> },
  nativeScopeChange: boolean,
  question: TestElement,
  scope: TestElement,
  confirm: TestElement,
  button: (text: string) => TestElement,
  sends: () => number,
): Promise<void> {
  const root = view.contentEl;
  const find = (text: string) => root.all().find((el) => el.textContent === text);

  // B-03: an ordinary lexical lifecycle publication is not a source change.
  const chat = view as unknown as {
    session: Parameters<typeof f.plugin.searchController.readRetainedChatHistory>[0];
  };
  const session = chat.session,
    controller = f.plugin.searchController;
  const history = controller.readRetainedChatHistory(session),
    revision = controller.sourceAuthorityRevision();
  assert.equal(history.length, 1);
  const assertRetained = () => {
    assert.ok(
      root.all().some((el) => el.tagName === 'summary' && el.textContent === 'Entire vault'),
    );
    assert.ok(find('Quotation'));
    assert.ok(find('REQ-LIFE-1'));
    assert.equal(chat.session, session);
    assert.deepEqual(controller.readRetainedChatHistory(session), history);
    assert.equal(controller.sourceAuthorityRevision(), revision);
    assert.equal(sends(), 1);
  };
  assert.equal((await controller.search(uiRequest('REQ-LIFE-1', 1))).ok, true);
  assertRetained();
  if (nativeScopeChange) {
    const old = f.plugin.standalone,
      lease = nativeOwner(f.plugin).nativeExclusions!;
    f.setNative(['fixture.md'], (path) => path === 'fixture.md');
    assert.equal(lease.scope.current(), false);
    assert.ok(find('No scope selected'));
    assert.equal(find('Quotation'), undefined);
    assert.ok(!root.all().some((el) => el.className === 'oks-chat-coverage' && el.textContent));
    assert.throws(() => controller.readRetainedChatHistory(session));
    confirm.onclick!();
    assert.equal(sends(), 1);
    const replacement = await nativeReady(f);
    assert.notEqual(replacement, old);
    assert.equal(replacement.status().sources, 0);
    assert.equal((await replacement.search(uiRequest('REQ-LIFE-1', 1))).hits.length, 0);
    return;
  }
  const selected = root.all().find((el) => el.type === 'checkbox');
  assert.ok(selected);
  selected.checked = true;
  selected.onchange?.();
  question.oninput?.();
  assert.equal(selected.checked, false);
  // Explicit shared revocation historically clears retained history, but
  // it does not change source identity or erase the user's selected scope.
  controller.invalidate();
  assert.ok(root.all().some((el) => el.tagName === 'summary' && el.textContent === 'Entire vault'));
  assert.equal(chat.session, session);
  assert.deepEqual(controller.readRetainedChatHistory(session), []);
  assert.equal(find('Quotation'), undefined);
  assert.equal(controller.sourceAuthorityRevision(), revision);
  controller.invalidateSource([]);
  assert.ok(find('No scope selected'));
  assert.equal(find('Quotation'), undefined);
  assert.throws(() => controller.readRetainedChatHistory(session));
  scope.value = 'vault-wide';
  scope.oninput?.();
  button('Apply scope').onclick!();
  assert.ok(root.all().some((el) => el.tagName === 'summary' && el.textContent === 'Entire vault'));
  await f.plugin.patchSettings((settings) => {
    settings.ai.generation = { state: 'disabled' };
  });
  assert.ok(find('No scope selected'));
  await view.onClose();
  assert.equal(root.children.length, 0);
  confirm.onclick!();
  assert.equal(sends(), 1);
}

for (const nativeScopeChange of [false, true])
  test(
    '06H.2 native registered chat separates retrieve, classify, preview and one-shot generation; stale controls cannot send; nativeScopeChange=' +
      nativeScopeChange,
    async () => {
      const f = await fixture();
      const file = Object.assign(new Empty(), { path: 'fixture.md' });
      Object.assign(f.plugin.app.vault, {
        getMarkdownFiles: () => [file],
        getAbstractFileByPath: (path: string) => (path === file.path ? file : null),
      });
      let sends = 0;
      const server = createChatFixtureServer(() => {
        sends++;
      });
      let view:
        | {
            contentEl: TestElement;
            onOpen(): Promise<void>;
            onClose(): Promise<void>;
          }
        | undefined;
      const wait = async <T>(read: () => T | undefined): Promise<T> => {
        const until = Date.now() + 3000;
        while (Date.now() < until) {
          const value = read();
          if (value !== undefined) return value;
          await new Promise((r) => setTimeout(r, 5));
        }
        assert.fail(
          'native synthetic UI did not reach expected phase: ' +
            view?.contentEl
              .all()
              .map((el) => el.textContent)
              .join(' | '),
        );
      };
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        const addr = server.address();
        assert.ok(addr && typeof addr !== 'string');
        await f.plugin.onload();
        f.layout();
        await f.internal.initializing;
        await f.plugin.standalone!.whenIdle();
        await f.plugin.patchSettings((settings) => {
          settings.ai.generation = {
            state: 'configured',
            transport: 'local',
            origin: 'http://127.0.0.1:' + addr.port,
            identity: { model: 'fixture', revision: 'v1' },
            limits: {
              timeoutMs: 1500,
              maxInputBytes: 4096,
              maxCandidates: 8,
              maxOutputTokens: 32,
              maxConcurrent: 1,
            },
          };
        });
        const factory = (f.plugin as unknown as HostPlugin).views.get('oks-native-chat');
        assert.ok(factory);
        view = factory({}) as NonNullable<typeof view>;
        await view.onOpen();
        const root = view.contentEl;
        const find = (text: string) => root.all().find((el) => el.textContent === text);
        const button = (text: string) => {
          const el = find(text);
          assert.ok(el, 'button ' + text);
          assert.equal(typeof el.onclick, 'function');
          return el;
        };
        const control = (label: string) => {
          const el = root.all().find((el) => el.attributes.get('aria-label') === label);
          assert.ok(el, label);
          return el;
        };
        const question = control('Question');
        question.value = 'REQ-LIFE-1';
        question.oninput?.();
        button('Find sources').onclick!();
        assert.equal(sends, 0);
        assert.ok(find('Choose and apply a valid search scope.'));
        const scope = control('Scope');
        const scopePanel = root.all().find((el) => el.tagName === 'details');
        assert.ok(scopePanel?.open);
        const fields = root.all().find((el) => el.className === 'oks-chat-fields');
        assert.ok(fields?.hidden);
        scope.value = 'properties';
        scope.oninput?.();
        assert.equal(fields.hidden, false);
        scope.value = 'vault-wide';
        scope.oninput?.();
        assert.equal(fields.hidden, true);
        button('Apply scope').onclick!();
        assert.equal(scopePanel.open, false);
        const retrieve = button('Find sources'),
          bind = async () => {
            retrieve.onclick!();
            const password = await wait(() => root.all().find((el) => el.type === 'password'));
            const coverage = root
              .all()
              .find((el) => el.className === 'oks-chat-coverage' && el.textContent);
            assert.ok(coverage);
            assert.ok(coverage.textContent.includes('Eligible sources:'));
            const coverageText = coverage.textContent;
            assert.equal(sends, 0);
            password.value = 'fixture-token';
            button('Review data for AI answer').onclick!();
            assert.equal(password.value, '');
            const prepare = await wait(() => find('Review request'));
            assert.equal(coverage.textContent, coverageText);
            for (const select of root
              .all()
              .filter((el) => el.attributes.get('aria-label') === 'Classification'))
              select.value = 'synthetic';
            prepare.onclick!();
            const send = await wait(() => find('Send once'));
            assert.equal(coverage.textContent, coverageText);
            return send;
          };
        const stale = await bind();
        assert.equal(sends, 0);
        question.oninput?.();
        stale.onclick!();
        assert.equal(sends, 0);
        const confirm = await bind();
        assert.equal(sends, 0);
        confirm.onclick!();
        confirm.onclick!();
        await wait(() => find('Answer ready.'));
        assert.equal(sends, 1);
        assert.ok(find('Quotation'));
        assert.ok(find('REQ-LIFE-1'));
        assert.ok(
          root
            .all()
            .some(
              (el) =>
                el.className === 'oks-chat-coverage' &&
                el.textContent.includes('Eligible sources:'),
            ),
        );
        confirm.onclick!();
        assert.equal(sends, 1);
        await verifyNativeChatRetirement(
          f,
          view,
          nativeScopeChange,
          question,
          scope,
          confirm,
          button,
          () => sends,
        );
      } finally {
        await view?.onClose();
        await new Promise<void>((r) => server.close(() => r()));
        await f.cleanup();
      }
    },
  );

test('06B.2c graph configuration retirement precedes persistence; failure closes graph and explicit retry restores only committed mapping',async()=>{
  const {parseGraphDraft}=await import('../plugin/src/search/graph-settings');
  const mapping=parseGraphDraft(JSON.stringify({schemaVersion:'oks-06b-mapping-v1',rules:[]}))!;
  const f=await fixture();
  const scope={mode:'vault-wide'},signal=new AbortController().signal;
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    const engine=f.plugin.standalone!;
    assert.throws(()=>engine.captureGraphScope(scope,signal),/GRAPH_DISABLED/);
    await f.plugin.patchSettings(s=>{s.graph={state:'configured',mapping};});
    const old=engine.captureGraphScope(scope,signal);
    const first=await old.read();assert.equal(first.nodes.length,1);
    await f.plugin.patchSettings(s=>{s.presentationMode='expert';});
    assert.equal(old.current(),true); // presentation-only change does not retire
    const save=f.plugin.saveData.bind(f.plugin);
    let entered!:()=>void, release!:()=>void;
    const started=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);
    Object.assign(f.plugin,{saveData:async()=>{entered();await hold;throw new Error('fixture save failure');}});
    try{
      const pending=f.plugin.patchSettings(s=>{s.graph={state:'disabled'};});
      const failure=assert.rejects(pending);
      await started;
      assert.equal(old.current(),false);assert.throws(()=>engine.captureGraphScope(scope,signal),/GRAPH_DISABLED/);
      release();await failure;
      assert.throws(()=>engine.captureGraphScope(scope,signal),/GRAPH_DISABLED/);
      assert.equal(engine.status().status,'ready');
    }finally{release();Object.assign(f.plugin,{saveData:save});}
    await f.plugin.patchSettings(s=>{s.graph={state:'configured',mapping};});
    assert.equal((await engine.captureGraphScope(scope,signal).read()).scopedProjectionId,first.scopedProjectionId);
    await f.plugin.patchSettings(s=>{s.graph={state:'disabled'};});
    assert.throws(()=>engine.captureGraphScope(scope,signal),/GRAPH_DISABLED/);
  }finally{await f.cleanup();}
});

test('06B.2c persisted graph mapping loads on startup while malformed graph does not disable Basic',async()=>{
  const {parseGraphDraft}=await import('../plugin/src/search/graph-settings');
  for(const invalid of [false,true]){
    const f=await fixture();
    try{
      const mapping=parseGraphDraft('{"schemaVersion":"oks-06b-mapping-v1","rules":[]}')!;
      Object.assign(f.plugin,{saved:{...defaultSettings(),graph:{state:'configured',mapping:invalid?{bad:true}:mapping}}});
      await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
      const engine=f.plugin.standalone!,scope={mode:'vault-wide'},signal=new AbortController().signal;
      assert.equal(engine.status().status,'ready');
      if(invalid){assert.equal(f.plugin.settings.graph?.state,'invalid');assert.throws(()=>engine.captureGraphScope(scope,signal),/GRAPH_DISABLED/);}
      else assert.equal((await engine.captureGraphScope(scope,signal).read()).nodes.length,1);
      const basic=await engine.search({protocolVersion:2,requestId:'graph-basic',query:'REQ-LIFE-1',requestedMode:'lexical',limit:5});
      assert.equal(basic.status,'ok');assert.equal(basic.hits.length,1);
    }finally{await f.cleanup();}
  }
});


test('P0.3 effective preview is read-only, scope-bound and survives reload',async()=>{
  const f=await fixture();let replacement:LifecycleTestPlugin|undefined;
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  Object.assign(f.plugin.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  Object.assign(f.plugin.app.workspace,{getActiveFile:()=>file});
  const config=defaultEffectivePolicyConfig();
  const provider={state:'configured',transport:'cloud',origin:'https://api.example.com',identity:{model:'synthetic',revision:'v1'},
    limits:{timeoutMs:1000,maxInputBytes:2048,maxCandidates:10,maxOutputTokens:128,maxConcurrent:1}} as const;
  const settings=defaultSettings();settings.effectivePolicy=config;
  settings.ai.generation=provider;settings.ai.reranking=provider;settings.ai.embedding=provider;
  Object.assign(f.plugin,{saved:settings});
  const port=(p:LifecycleTestPlugin)=>p as unknown as {
    previewEffectivePolicy(c:EffectivePolicyConfig):Promise<EffectivePolicyDecision>;
    policyHostState(i:Pick<ProcessingPolicyInput<'generation'|'reranking'|'embedding'>,'role'|'scopeId'|'scopeSources'|'sources'>):GenerationPolicyHostState|null;
    sourceReader:BoundedVaultReader;
  };
  try{
    await f.plugin.onload();f.layout();await f.internal.initializing;await f.plugin.standalone!.whenIdle();
    assert.equal(nativeLifecycleOwner(f.plugin),undefined);
    const original=await readFile(join(f.vault,file.path));
    assert.equal((await port(f.plugin).previewEffectivePolicy(config)).reason,'default-denied');
    const eligible={...config,verifiedAbsent:'eligible'} as const;
    assert.equal((await port(f.plugin).previewEffectivePolicy(eligible)).reason,'eligible-absent');
    for(const role of ['generation','reranking','embedding'] as const){
      const state=port(f.plugin).policyHostState({role,scopeId:port(f.plugin).sourceReader.rootId,
        scopeSources:[{sourceId:file.path,sourceSha256:hash(original)}],sources:[]});
      assert.ok(state);assert.equal(state.profile,null);assert.equal(state.mode,'effective');assert.deepEqual(state.materials,[]);
      assert.deepEqual(state.effective?.origins,[null]);
      assert.equal(state.rules,undefined);assert.deepEqual(state.effective?.config,config);
    }
    const reader=port(f.plugin).sourceReader;
    const read=reader.readVerifiedOriginal.bind(reader);
    let reads=0;
    reader.readVerifiedOriginal=async path=>{reads++;return read(path);};
    try{
      assert.equal((await port(f.plugin).previewEffectivePolicy(eligible)).reason,'eligible-absent');
      assert.equal(reads,2);
      const entered=deferredDrain(),gate=deferredDrain();
      reader.readVerifiedOriginal=async path=>{reads++;const proof=await read(path);entered.release();await gate.promise;return proof;};
      const pending=port(f.plugin).previewEffectivePolicy(eligible);
      const rejected=assert.rejects(pending,/SOURCE_CHANGED|CANCELLED|SOURCE_REJECTED/);
      await entered.promise;
      try{
        const basic=await f.plugin.searchController.search(uiRequest('REQ-LIFE-1',1));
        assert.ok(basic.ok&&basic.value.status==='ok');
        f.plugin.searchController.cancelLocalPolicyPreview();
      }finally{gate.release();}
      await rejected;
      assert.equal(reads,3);
    }
    finally{reader.readVerifiedOriginal=read;}
    assert.equal(reads,3);
    assert.deepEqual(await readFile(join(f.vault,file.path)),original);
    const rev=f.plugin.searchController.sourceAuthorityRevision();
    await f.plugin.patchSettings(s=>{s.effectivePolicy=eligible;});
    assert.equal(f.plugin.searchController.sourceAuthorityCurrent(rev),false);
    assert.deepEqual(f.plugin.settings.effectivePolicy,eligible);
    assert.equal(nativeLifecycleOwner(f.plugin),undefined);
    // The silent descriptor replacement must be reconciled before a ready search.
    f.plugin.standalone!.reconcile();await f.plugin.standalone!.whenIdle();
    const search=await f.plugin.searchController.search(uiRequest('REQ-LIFE-1',1));
    assert.ok(search.ok&&search.value.status==='ok');assert.equal(search.value.hits.length,1);
    f.plugin.onunload();
    await assert.rejects(port(f.plugin).previewEffectivePolicy(eligible),/SOURCE_REJECTED/);
    replacement=replacementPlugin(f);await replacement.onload();f.layout();
    await (replacement as unknown as {initializing:Promise<void>}).initializing;
    await replacement.standalone!.whenIdle();
    assert.equal(nativeLifecycleOwner(replacement),undefined);
    assert.deepEqual(replacement.settings.effectivePolicy,eligible);
    assert.equal((await port(replacement).previewEffectivePolicy(eligible)).reason,'eligible-absent');
    assert.deepEqual(await readFile(join(f.vault,file.path)),original);
  }finally{replacement?.onunload();await f.cleanup();}
});

for (const route of ['reset', 'basic', 'source', 'settings', 'generation'] as const)
  test(
    'B-03 native ChatView observes identity without opening lifecycle admission: ' + route,
    async (t) => {
      const f = await fixture();
      let view:
        | {
            contentEl: TestElement;
            onOpen(): Promise<void>;
            onClose(): Promise<void>;
            applyHostScope(scope: { mode: 'vault-wide' }): void;
          }
        | undefined;
      let off = () => {};
      try {
        await f.plugin.onload();
        f.layout();
        await f.internal.initializing;
        await f.plugin.standalone!.whenIdle();
        const factory = (f.plugin as unknown as HostPlugin).views.get('oks-native-chat');
        assert.ok(factory);
        view = factory({}) as NonNullable<typeof view>;
        await view.onOpen();
        view.applyHostScope({ mode: 'vault-wide' });
        const root = view.contentEl,
          controller = f.plugin.searchController;
        const find = (text: string) => root.all().find((el) => el.textContent === text);
        const question = root.all().find((el) => el.attributes.get('aria-label') === 'Question');
        const retrieve = find('Find sources');
        assert.ok(question && retrieve?.onclick);
        question.value = 'REQ-LIFE-1';
        question.oninput?.();
        const revision = controller.sourceAuthorityRevision(),
          scope = 'Entire vault';
        assert.ok(root.all().some((el) => el.tagName === 'summary' && el.textContent === scope));
        const admission = t.mock.method(controller, 'startRetainedChatTurn');
        const observed: boolean[] = [];
        off = controller.subscribe(() => {
          observed.push(
            !controller.sourceAuthorityCurrent(controller.sourceAuthorityRevision()) &&
              controller.captureSourceAuthority() === null,
          );
          retrieve.onclick!();
        });
        if (route === 'reset') controller.invalidate();
        else if (route === 'basic')
          assert.equal((await controller.search(uiRequest('REQ-LIFE-1', 1))).ok, true);
        else if (route === 'source') controller.invalidateSource([]);
        else if (route === 'settings')
          await f.plugin.patchSettings((settings) => {
            settings.propertiesEnabled = !settings.propertiesEnabled;
          });
        else {
          const engine = f.plugin.standalone!,
            status = engine.status.bind(engine);
          t.mock.method(engine, 'status', () => ({
            ...status(),
            generationId: hash('different-synthetic-generation'),
          }));
          controller.invalidate();
        }
        assert.ok(observed.length > 0 && observed.every(Boolean));
        assert.equal(admission.mock.callCount(), 0, 'observer must not admit a retained turn');
        if (route === 'reset' || route === 'basic') {
          assert.ok(root.all().some((el) => el.tagName === 'summary' && el.textContent === scope));
          assert.equal(controller.sourceAuthorityRevision(), revision);
          assert.equal(controller.sourceAuthorityCurrent(revision), true);
        } else {
          assert.ok(find('No scope selected'));
          assert.equal(controller.sourceAuthorityCurrent(revision), route === 'generation');
        }
      } finally {
        off();
        await view?.onClose();
        await f.cleanup();
      }
    },
  );

// GS4: real main -> Obsidian navigator adapter; only Basic uses the narrow
// fence. The default navigator entry remains strict for every other caller.
for(const afterSignal of [false,true])test('GS4 host current Basic open with failed scoped pin: '+afterSignal,async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const raw='# Synthetic\nREQ-LIFE-1: local only.\n';
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  let selects=0,selection='',fault=true,attempts=0;
  const editor={
    getValue:()=>raw,
    getRange:(from:{line:number;ch:number},to:{line:number;ch:number})=>
      raw.split('\n')[from.line]!.slice(from.ch,to.ch),
    setSelection(from:{line:number;ch:number},to:{line:number;ch:number}){
      selects++;selection=this.getRange(from,to);
    },
    getSelection:()=>selection,scrollIntoView:()=>{},focus:()=>{},
  };
  const view=Object.assign(new Empty(),{file,editor});
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  Object.assign(p.app.workspace,{getLeaf:()=>({view,openFile:async()=>{}})});
  const entered=deferredDrain(),gate=deferredDrain();
  let restoreRead:undefined|(()=>void);
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const host=p as unknown as {sourceReader:BoundedVaultReader;navigator:SourceNavigator<unknown>};
    const reader=host.sourceReader,read=reader.read.bind(reader);
    let held=false;
    reader.read=async path=>{
      const bytes=await read(path);
      if(!held){held=true;entered.release();await gate.promise;}
      return bytes;
    };
    restoreRead=()=>{reader.read=read;};
    const scope={mode:'vault-wide'};
    const request={requestId:'gs4-host',query:'REQ-LIFE-1',limit:5,matchMode:'literal'};
    const turn=c.startScopedChatRetrieval(scope,request);
    await navigationWatchdog(entered.promise);
    const internal=c as unknown as {scopedRetrieval?:{abort:AbortController};
      retirement:{obligations:{owner?:AbortController;failed?:boolean}[]}};
    const owner=internal.scopedRetrieval!.abort,abort=owner.abort.bind(owner);
    owner.abort=()=>{
      attempts++;
      if(fault&&!afterSignal)throw Error('synthetic before signal');
      abort();
      if(fault)throw Error('synthetic after signal');
    };
    turn.cancel();assert.equal((await turn.result).ok,false);
    const pin=internal.retirement.obligations.find(item=>item.owner===owner);
    assert.ok(pin?.failed);
    const basic=await c.search(uiRequest('REQ-LIFE-1',1));assert.ok(basic.ok);
    const hit=basic.value.hits[0]!;
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.equal(c.basicNavigationTransition(),false);
    await assert.rejects(host.navigator.open(hit),/NAVIGATION_REJECTED/);
    assert.equal(selects,0);
    assert.equal((await c.open(0,hit)).ok,true);
    assert.equal(selects,1);
    assert.equal(attempts,1);
    // A real shared hook fault still denies Basic in the presence of the
    // independent failed pin; recovering that hook does not retry the pin.
    const invalidate=host.navigator.invalidate.bind(host.navigator);
    let hookFault=true;
    host.navigator.invalidate=()=>{if(hookFault)throw Error('synthetic hook fault');invalidate();};
    try{
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,false);
      assert.equal((await c.open(0,hit)).ok,false);
      assert.equal(selects,1);
      hookFault=false;
      assert.equal((await c.search(uiRequest('REQ-LIFE-1',1))).ok,true);
      assert.equal((await c.open(0)).ok,true);
      assert.equal(selects,2);
      assert.equal(attempts,1);
      assert.ok(internal.retirement.obligations.includes(pin));
    }finally{hookFault=false;host.navigator.invalidate=invalidate;}
    gate.release();await p.standalone!.whenIdle();
    for(let i=0;i<100&&internal.scopedRetrieval;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(internal.scopedRetrieval,undefined);
    assert.ok(internal.retirement.obligations.includes(pin));
    // The failed pin is not authority to navigate a changed original.
    await writeFile(join(f.vault,'fixture.md'),raw.replace('local only','changed'));
    assert.equal((await c.open(0)).ok,false);assert.equal(selects,2);
    fault=false;assert.equal(c.control('rebuild').ok,true);assert.equal(attempts,2);
    assert.ok(!internal.retirement.obligations.includes(pin));
  }finally{fault=false;gate.release();restoreRead?.();await f.cleanup();}
});

// HS2 prerequisite: logical revocation alone is not the physical host handoff.
// Keep the existing source-owner barrier until the exact old navigator settles.
for(const transition of ['disable-reenable','reload','native-change'] as const)
for(const boundary of ['first-read','editor-open'] as const)
test('HS2 navigation drain: '+transition+' / '+boundary,async()=>{
  const f=await fixture(),p=f.plugin,c=p.searchController;
  const raw='# Synthetic\nREQ-LIFE-1: local only.\n';
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  const entered=deferredDrain(),gate=deferredDrain(),closed=deferredDrain();
  let opens=0,selects=0,settled=false,held=false;
  const editor={getValue:()=>raw,getSelection:()=>'',setSelection:()=>{selects++;},scrollIntoView:()=>{},focus:()=>{}};
  const view=Object.assign(new Empty(),{file,editor});
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  const hold=async()=>{if(!held){held=true;entered.release();await gate.promise;settled=true;}};
  Object.assign(p.app.workspace,{getLeaf:()=>({view,openFile:async()=>{opens++;if(boundary==='editor-open')await hold();}})});
  let opening:ReturnType<typeof c.open>|undefined,replacement:InstanceType<typeof PluginClass>|undefined;
  let transitionWork:Promise<unknown>|undefined;
  try{
    await p.onload();f.layout();await f.internal.initializing;await p.standalone!.whenIdle();
    const old=p.standalone!,close=old.close.bind(old);
    old.close=async()=>{try{await close();}finally{closed.release();}};
    const {sourceReader:reader}=p as unknown as {sourceReader:BoundedVaultReader};
    const basic=await c.search(uiRequest('REQ-LIFE-1',1));assert.ok(basic.ok);assert.ok(basic.value.hits.length);
    if(boundary==='first-read'){
      const read=reader.read.bind(reader);
      reader.read=async path=>{const bytes=await read(path);await hold();return bytes;};
    }
    opening=c.open(0);
    await navigationWatchdog(entered.promise);
    // Superseding ordinary navigation must not turn it into a Basic dependency.
    const current=await navigationWatchdog(c.search(uiRequest('REQ-LIFE-1',1)));
    assert.ok(current.ok);assert.ok(current.value.hits.length);assert.equal(settled,false);
    const barriers=(globalThis as unknown as Record<symbol,Map<string,Promise<void>>>)[Symbol.for('oks.standalone.close-barriers')]!;
    if(transition==='disable-reenable'){
      const disabling=p.updateSettings({...p.settings,enabled:false});
      const enabling=p.updateSettings({...p.settings,enabled:true});
      transitionWork=Promise.all([disabling,enabling]);
    }else if(transition==='native-change'){
      f.setNative([]);
      transitionWork=f.internal.settingsQueue;
    }else{
      p.onunload();
      replacement=new PluginClass(p.app,{id:p.manifest.id} as never);
      Object.assign(replacement,{app:p.app,manifest:p.manifest});
      await replacement.onload();f.layout();
      transitionWork=(replacement as unknown as {initializing?:Promise<void>}).initializing;
      assert.ok(transitionWork);
    }
    await navigationWatchdog(closed.promise);
    const barrier=barriers.get(reader.rootId);
    assert.ok(barrier,'old source handoff barrier must survive writer close');
    let drained=false;void barrier.then(()=>{drained=true;});
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(drained,false);assert.equal(settled,false);
    assert.equal(SyntheticWorker.instances.length,1);
    assert.equal(p.standalone,undefined);
    assert.equal(replacement?.standalone,undefined);
    const before=opens;
    gate.release();
    assert.equal((await navigationWatchdog(opening)).ok,false);
    await navigationWatchdog(transitionWork);
    await navigationWatchdog(barrier);
    const next=transition==='reload'?replacement!:p;
    assert.ok(next.standalone);assert.notEqual(next.standalone,old);
    await next.standalone!.whenIdle();
    assert.equal(settled,true);assert.equal(selects,0);assert.equal(opens,before);
    assert.equal(SyntheticWorker.instances.length,2);
    const result=await next.searchController.search(uiRequest('REQ-LIFE-1',1));
    assert.ok(result.ok);assert.ok(result.value.hits.length);
  }finally{
    gate.release();await opening?.catch(()=>{});await transitionWork?.catch(()=>{});
    replacement?.onunload();await f.cleanup();
  }
});

type NativeOwnerProbe={sourceReader:BoundedVaultReader;nativeExclusions?:{scope:{revision:string;current():boolean}};runProbe():Promise<void>;
  previewEffectivePolicy(c:EffectivePolicyConfig):Promise<EffectivePolicyDecision>};
const nativeOwner=(p:InstanceType<typeof PluginClass>)=>p as unknown as NativeOwnerProbe;
async function nativeReady(f:Awaited<ReturnType<typeof fixture>>){
  await f.internal.settingsQueue;
  await f.internal.initializing;
  const engine=f.plugin.standalone;assert.ok(engine,f.plugin.standaloneError??'missing scoped owner');
  await engine.whenIdle();assert.equal(engine.status().status,'ready');
  return engine;
}

test('HS1/HS3 production host applies delegated file/folder/descendant/pattern matches before originals, UI/API and typed Properties',async()=>{
  const f=await fixture(),p=f.plugin;
  const paths=['fixture.md','hidden/file.md','hidden/deep/child.md','hidden-other/visible.md','secret.rule.md'];
  const excluded=new Set(['fixture.md','hidden/file.md','hidden/deep/child.md','secret.rule.md']);
  const raw='---\nscore: 17\n---\n# Scope\nHSNATIVE common marker.\n';
  const files=new Map(paths.map(path=>[path,Object.assign(new Empty(),{path})]));
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[...files.values()],getAbstractFileByPath:(path:string)=>files.get(path)??null});
  try{
    for(const path of paths){await mkdir(join(f.vault,path,'..'),{recursive:true});await writeFile(join(f.vault,path),raw);}
    f.setNative(['fixture.md','hidden/','/\\.rule\\.md$/'],path=>excluded.has(path),false);
    await p.onload();f.layout();const engine=await nativeReady(f);
    const reader=nativeOwner(p).sourceReader;
    assert.deepEqual(await reader.list(),['hidden-other/visible.md']);
    assert.equal(engine.status().sources,1);
    const request=uiRequest('HSNATIVE common marker.',20);
    const direct=await p.api.request({apiVersion:1,operation:'search',request});
    assert.ok(direct.ok&&typeof direct.value==='object'&&'hits' in direct.value&&direct.value.status==='ok');
    assert.deepEqual(direct.value.hits.map(hit=>hit.sourceId),['hidden-other/visible.md']);
    const typed=await p.searchController.search(uiRequest('',20,[{key:'score',valueType:'number',operator:'eq',value:17}]));
    assert.ok(typed.ok&&typed.value.status==='ok');
    assert.deepEqual(typed.value.hits.map(hit=>hit.sourceId),['hidden-other/visible.md']);
    let editorReads=0;
    const file=files.get('fixture.md')!;
    const editor={getValue(){editorReads++;throw Error('forbidden editor content');},listSelections(){throw Error('forbidden selection');}};
    Object.assign(p.app.workspace,{getActiveViewOfType:()=>({file,editor})});
    for(const kind of ['active-note','editor-selection'] as const)await assert.rejects(p.openChat(kind),/SOURCE_REJECTED/);
    assert.equal(editorReads,0);
    for(const path of excluded)await assert.rejects(reader.read(path),/SEARCH_SCOPE_RESTRICTED/);
    assert.equal(f.nativeConfig.size,1);
    p.onunload();assert.equal(f.nativeConfig.size,0);
  }finally{await f.cleanup();}
});

test('P0.3 preview retires on native scope change; excluded original has zero preview reads',async()=>{
  const f=await fixture(),p=f.plugin;
  const file=Object.assign(new Empty(),{path:'fixture.md'});
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  Object.assign(p.app.workspace,{getActiveFile:()=>file});
  const config={...defaultEffectivePolicyConfig(),verifiedAbsent:'eligible'} as const;
  const gate=deferredDrain(),entered=deferredDrain();
  let pending:Promise<EffectivePolicyDecision>|undefined;
  try{
    await p.onload();f.layout();const old=await nativeReady(f);
    const reader=nativeOwner(p).sourceReader,read=reader.readVerifiedOriginal.bind(reader);
    let reads=0;
    reader.readVerifiedOriginal=async path=>{reads++;const proof=await read(path);entered.release();await gate.promise;return proof;};
    pending=nativeOwner(p).previewEffectivePolicy(config);
    const rejected=assert.rejects(pending,/SOURCE_CHANGED|CANCELLED|SOURCE_REJECTED|SEARCH_SCOPE_RESTRICTED/);
    await entered.promise;
    f.setNative(['fixture.md'],path=>path==='fixture.md');
    assert.equal(p.standalone,undefined);
    gate.release();await rejected;
    const next=await nativeReady(f);assert.notEqual(next,old);assert.equal(reads,1);
    const restricted=nativeOwner(p).sourceReader,restrictedRead=restricted.readVerifiedOriginal.bind(restricted);
    let excludedReads=0;
    restricted.readVerifiedOriginal=async path=>{excludedReads++;return restrictedRead(path);};
    await assert.rejects(nativeOwner(p).previewEffectivePolicy(config),/SOURCE_REJECTED/);
    assert.equal(excludedReads,0);
    f.setNative([]);await nativeReady(f);
    assert.equal((await nativeOwner(p).previewEffectivePolicy(config)).reason,'eligible-absent');
  }finally{gate.release();await pending?.catch(()=>{});await f.cleanup();}
});

for(const mode of ['active-note-change-back','settings','same-byte-replacement','unload'] as const)
test('P0.3 preview cannot publish across '+mode,async()=>{
  const f=await fixture(),p=f.plugin;
  const file=Object.assign(new Empty(),{path:'fixture.md'}),other=Object.assign(new Empty(),{path:'other.md'});
  let active=file;
  const workspaceEvents=new Map<string,()=>void>();
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[file],getAbstractFileByPath:(path:string)=>path===file.path?file:null});
  Object.assign(p.app.workspace,{getActiveFile:()=>active,on:(event:string,callback:()=>void)=>{workspaceEvents.set(event,callback);return {};}});
  const config={...defaultEffectivePolicyConfig(),verifiedAbsent:'eligible'} as const;
  const entered=deferredDrain(),gate=deferredDrain();
  let pending:Promise<EffectivePolicyDecision>|undefined,change:Promise<unknown>|undefined;
  try{
    await p.onload();f.layout();const engine=await nativeReady(f);
    const reader=nativeOwner(p).sourceReader,read=reader.readVerifiedOriginal.bind(reader);
    let reads=0;
    reader.readVerifiedOriginal=async path=>{reads++;const proof=await read(path);if(reads===1){entered.release();await gate.promise;}return proof;};
    pending=nativeOwner(p).previewEffectivePolicy(config);
    const rejected=assert.rejects(pending,/SOURCE_CHANGED|CANCELLED|SOURCE_REJECTED|SEARCH_SCOPE_RESTRICTED/);
    await entered.promise;
    if(mode==='active-note-change-back'){
      active=other;workspaceEvents.get('file-open')!();
      active=file;workspaceEvents.get('file-open')!();
    }else if(mode==='settings'){
      change=p.patchSettings(s=>{s.effectivePolicy=defaultEffectivePolicyConfig();});
      await new Promise(resolve=>setImmediate(resolve));
    }else if(mode==='same-byte-replacement'){
      const path=join(f.vault,file.path),bytes=await readFile(path);
      await rename(path,join(f.root,'old-original'));await writeFile(path,bytes);
    }else p.onunload();
    gate.release();await rejected;await change;
    assert.equal(reads,mode==='same-byte-replacement'?2:1);
    if(mode==='active-note-change-back'){
      await engine.whenIdle();
      assert.equal((await nativeOwner(p).previewEffectivePolicy(config)).reason,'eligible-absent');
    }
  }finally{gate.release();await pending?.catch(()=>{});await change?.catch(()=>{});await f.cleanup();}
});

test('HS2 native config change-back and restored generation never revive the old owner',async()=>{
  const f=await fixture(),p=f.plugin;
  const gate=deferredDrain(),entered=deferredDrain();
  try{
    await p.onload();f.layout();const old=await nativeReady(f);
    const lease=nativeOwner(p).nativeExclusions!;
    const close=old.close.bind(old);old.close=async()=>{await close();entered.release();await gate.promise;};
    f.setNative(['fixture.md'],path=>path==='fixture.md');
    await navigationWatchdog(entered.promise);
    assert.equal(lease.scope.current(),false);assert.equal(p.standalone,undefined);
    assert.equal(f.nativeConfig.size,0);
    f.setNative([]);
    assert.equal((await p.searchController.search(uiRequest('REQ-LIFE-1',1))).ok,false);
    assert.equal(SyntheticWorker.instances.length,1);
    gate.release();const next=await nativeReady(f);
    assert.notEqual(next,old);assert.notEqual(nativeOwner(p).nativeExclusions!.scope.revision,lease.scope.revision);
    assert.equal(lease.scope.current(),false);
    assert.equal((await next.search(uiRequest('REQ-LIFE-1',1))).hits.length,1);
    assert.equal(f.nativeConfig.size,1);
  }finally{gate.release();await f.cleanup();}
});

for(const mode of ['missed-event','matcher-replacement','matcher-failure'] as const)
test('HS2 fail-closed native observation and bounded explicit recovery: '+mode,async()=>{
  const f=await fixture(),p=f.plugin;
  try{
    await p.onload();f.layout();const old=await nativeReady(f);
    const lease=nativeOwner(p).nativeExclusions!;
    const response=await p.searchController.search(uiRequest('REQ-LIFE-1',1));
    assert.ok(response.ok&&response.value.hits.length===1);
    if(mode==='missed-event')f.setNative(['fixture.md'],()=>true,false);
    else if(mode==='matcher-replacement')f.app.metadataCache.isUserIgnored=()=>true;
    else f.setNative(null,()=>{throw Error('broken native matcher');},false);
    if(mode==='matcher-failure')await p.searchController.search(uiRequest('REQ-LIFE-1',1));
    else assert.equal(p.searchController.snapshot().response,null);
    await f.internal.settingsQueue;
    assert.equal(p.standalone,undefined);assert.equal(lease.scope.current(),false);
    assert.equal(p.searchController.snapshot().response,null);
    assert.equal(SyntheticWorker.instances.length,1);
    assert.equal(f.nativeConfig.size,0);
    f.app.metadataCache.isUserIgnored=()=>false;f.setNative([]);
    await p.controlSearch('rebuild');const next=await nativeReady(f);
    assert.notEqual(next,old);assert.equal((await next.search(uiRequest('REQ-LIFE-1',1))).hits.length,1);
  }finally{await f.cleanup();}
});

for(const [label,rules] of [['unknown',undefined],['malformed',[42]]] as const)
test('HS1 native startup '+label+' never starts a parser; explicit repair recovers',async()=>{
  const f=await fixture();
  try{
    f.setNative(rules,()=>false,false);await f.plugin.onload();f.layout();await f.internal.initializing;
    assert.equal(f.plugin.standalone,undefined);assert.equal(f.plugin.standaloneError,'SEARCH_SCOPE_INVALID');
    assert.equal(SyntheticWorker.instances.length,0);assert.equal(f.nativeConfig.size,0);
    f.setNative([]);await f.plugin.controlSearch('rebuild');
    const next=await nativeReady(f);assert.equal(next.status().sources,1);
  }finally{await f.cleanup();}
});

for(const boundary of ['engine-close','navigation-drain'] as const)
test('HS2 rejected '+boundary+' denies exact replacement including reload',async()=>{
  const f=await fixture(),p=f.plugin;let replacement:InstanceType<typeof PluginClass>|undefined;
  try{
    await p.onload();f.layout();const old=await nativeReady(f);
    if(boundary==='engine-close'){const close=old.close.bind(old);old.close=async()=>{await close();throw Error('synthetic close rejection');};}
    else {const nav=(p as unknown as {navigator:SourceNavigator<unknown>}).navigator;nav.drainDisposed=async()=>{throw Error('synthetic navigation drain rejection');};}
    f.setNative([]);await f.internal.settingsQueue;
    assert.equal(p.standalone,undefined);assert.equal(f.nativeConfig.size,0);
    await p.controlSearch('rebuild');assert.equal(p.standalone,undefined);
    p.onunload();replacement=replacementPlugin(f);await replacement.onload();f.layout();
    await (replacement as unknown as {initializing:Promise<void>}).initializing;
    assert.equal(replacement.standalone,undefined);assert.equal(SyntheticWorker.instances.length,1);
  }finally{replacement?.onunload();await f.cleanup();}
});

test('HS2 reentrant native retirement within source retirement wave recovers after the exact outer wave',async()=>{
  const f=await fixture(),p=f.plugin;
  try{
    await p.onload();f.layout();const old=await nativeReady(f);
    const lease=nativeOwner(p).nativeExclusions!;
    p.searchController.invalidateSource([()=>{
      f.setNative(['fixture.md'],path=>path==='fixture.md');
      assert.equal(lease.scope.current(),false);
      assert.equal(p.standalone,undefined);
    }]);
    const next=await nativeReady(f);
    assert.notEqual(next,old);
    assert.equal(lease.scope.current(),false);
    assert.equal(next.status().sources,0);
    assert.equal(f.nativeConfig.size,1);
  }finally{await f.cleanup();}
});

for(const rejected of [false,true])test('HS2 native handoff waits for exact tracked source drains, rejected='+rejected,async()=>{
  const f=await fixture(),p=f.plugin;
  const first=deferredDrain(),second=deferredDrain();
  try{
    await p.onload();f.layout();const old=await nativeReady(f);
    p.searchController.trackSourceDrain(first.promise);
    p.searchController.trackSourceDrain(second.promise);
    f.setNative(['fixture.md'],path=>path==='fixture.md');
    assert.equal(p.standalone,undefined);
    let settled=false;void f.internal.settingsQueue.then(()=>{settled=true;});
    if(rejected)first.reject(Error('synthetic source drain failure'));else first.release();
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(settled,false);assert.equal(SyntheticWorker.instances.length,1);
    second.release();await f.internal.settingsQueue;
    if(rejected){
      assert.equal(p.standalone,undefined);
      await p.controlSearch('rebuild');assert.equal(p.standalone,undefined);
    }else{
      const next=await nativeReady(f);assert.notEqual(next,old);assert.equal(next.status().sources,0);
    }
  }finally{first.release();second.release();await f.cleanup();}
});

test('HS3 scoped production Graph, chat, Dense and legacy routes enforce one native authority',async()=>{
  const f=await fixture(),p=f.plugin;
  const paths=['fixture.md','allowed.md'],files=new Map(paths.map(path=>[path,Object.assign(new Empty(),{path})]));
  const raw='# Synthetic\nREQ-LIFE-1: local only.\n';
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[...files.values()],getAbstractFileByPath:(path:string)=>files.get(path)??null});
  const space:EmbeddingSpace={model:'fixture',revision:'v1',dimension:3,normalization:'unit-l2',
    serializationId:'utf8-verbatim-v1',queryInstructionId:'identity-v1',documentInstructionId:'identity-v1'};
  try{
    await writeFile(join(f.vault,'allowed.md'),raw);
    f.setNative(['fixture.md'],path=>path==='fixture.md',false);
    const {parseGraphDraft}=await import('../plugin/src/search/graph-settings');
    const mapping=parseGraphDraft('{"schemaVersion":"oks-06b-mapping-v1","rules":[]}')!;
    Object.assign(p,{saved:{...defaultSettings(),graph:{state:'configured',mapping}}});
    await p.onload();f.layout();await nativeReady(f);
    await p.patchSettings(s=>{s.ai.embedding={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
      identity:{model:space.model,revision:space.revision},
      limits:{timeoutMs:1500,maxInputBytes:4096,maxCandidates:8,maxOutputTokens:32,maxConcurrent:1}};});
    const reader=nativeOwner(p).sourceReader as unknown as {readDescriptor(path:string):Promise<unknown>};
    const read=reader.readDescriptor.bind(reader),reads:string[]=[];
    reader.readDescriptor=async path=>{reads.push(path);return read(path);};
    const scope=(sourceId:string)=>({mode:'selected',kind:'files',sourceIds:[sourceId]});
    const graphRequest={requestId:'hs3-graph',query:'REQ-LIFE-1',limit:5,matchMode:'literal',
      expansion:{depth:0,direction:'outgoing',fanOut:16,maxExpanded:32}};
    const graph=await p.searchController.graphSearch({...graphRequest,scope:{mode:'vault-wide'}});
    assert.ok(graph.ok);
    assert.deepEqual(graph.value.scope.sources.map(source=>source.sourceId),['allowed.md']);
    assert.ok(graph.value.candidates.length>0&&graph.value.candidates.every(c=>c.sourceId==='allowed.md'));
    assert.equal((await p.searchController.graphSearch({...graphRequest,scope:scope('fixture.md')})).ok,false);
    const chatRequest={requestId:'hs3-chat',query:'REQ-LIFE-1',limit:5,matchMode:'literal'};
    const chat=await p.searchController.startScopedChatRetrieval(scope('allowed.md'),chatRequest).result;
    assert.ok(chat.ok&&chat.value.hits.length>0&&chat.value.hits.every(hit=>hit.sourceId==='allowed.md'));
    const denied=await p.searchController.startScopedChatRetrieval(scope('fixture.md'),chatRequest).result;
    assert.ok(!denied.ok||denied.value.hits.length===0);
    const dense=(p as unknown as {denseHost:ApiDenseHost}).denseHost;
    const before=reads.length;
    await assert.rejects(dense.prepare({kind:'rebuild',paths:['fixture.md'],space}));
    assert.equal(reads.length,before);
    const preview=await dense.prepare({kind:'rebuild',paths:['allowed.md'],space});
    assert.ok(preview.evidence.length>0&&preview.evidence.every(hit=>hit.sourceId==='allowed.md'));
    // No confirmation or provider request. Legacy routes deny before worker
    // entry, source read, derived activation or navigation.
    await assert.rejects(p.ingestAdvancedPath('fixture.md'),/ADVANCED_UNAVAILABLE/);
    await assert.rejects(p.ingestAdvancedPath('allowed.md'),/ADVANCED_UNAVAILABLE/);
    assert.equal(await p.verifiedAdvancedResult('fixture.md'),null);
    await assert.rejects(p.indexAdvancedPath('fixture.md'),/MODEL_UNAVAILABLE/);
    await assert.rejects(p.searchAdvanced(legacyQuery),/MODEL_UNAVAILABLE/);
    await assert.rejects(p.openAdvancedHit({} as Parameters<typeof p.openAdvancedHit>[0]),/MODEL_UNAVAILABLE/);
    assert.ok(reads.length>0&&reads.every(path=>path==='allowed.md'));
    const basic=await p.searchController.search(uiRequest('REQ-LIFE-1',5));
    assert.ok(basic.ok&&basic.value.hits.every(hit=>hit.sourceId==='allowed.md'));
    assert.ok(basic.value.hits.length>0);
  }finally{await f.cleanup();}
});

test('HS2 native rename into and out of exclusions and delete/replacement stay incremental under the same owner',async()=>{
  const f=await fixture(),p=f.plugin;
  let file=Object.assign(new Empty(),{path:'fixture.md'});
  const files=new Map([[file.path,file]]),events=new Map<string,(file:unknown,oldPath?:string)=>void>();
  const on=f.app.vault.on.bind(f.app.vault);
  Object.assign(p.app.vault,{getMarkdownFiles:()=>[...files.values()],getAbstractFileByPath:(path:string)=>files.get(path)??null,
    on:(name:string,fn:(file:unknown,oldPath?:string)=>void)=>{
      if(name==='config-changed')return on(name,()=>fn(undefined));
      events.set(name,fn);return {};
    }});
  try{
    await mkdir(join(f.vault,'hidden'));
    f.setNative(['hidden/'],path=>path.startsWith('hidden/'),false);
    await p.onload();f.layout();const engine=await nativeReady(f);
    const lease=nativeOwner(p).nativeExclusions!;
    const reader=nativeOwner(p).sourceReader as unknown as {readDescriptor(path:string):Promise<unknown>};
    const read=reader.readDescriptor.bind(reader),reads:string[]=[];
    reader.readDescriptor=async path=>{reads.push(path);return read(path);};
    const move=async(path:string)=>{
      const old=file.path;await rename(join(f.vault,old),join(f.vault,path));
      files.delete(old);file.path=path;files.set(path,file);
      events.get('rename')!(file,old);await engine.whenIdle();
      assert.equal(p.standalone,engine);assert.equal(nativeOwner(p).nativeExclusions,lease);
      assert.equal(lease.scope.current(),true);
    };
    await move('hidden/fixture.md');
    assert.equal((await engine.search(uiRequest('REQ-LIFE-1',5))).hits.length,0);
    await move('visible.md');
    assert.deepEqual((await engine.search(uiRequest('REQ-LIFE-1',5))).hits.map(hit=>hit.sourceId),['visible.md']);
    await rm(join(f.vault,file.path));files.delete(file.path);events.get('delete')!(file);await engine.whenIdle();
    assert.equal((await engine.search(uiRequest('REQ-LIFE-1',5))).hits.length,0);
    file=Object.assign(new Empty(),{path:'visible.md'});
    await writeFile(join(f.vault,file.path),'# Replacement\nREQ-LIFE-2: local only.\n');files.set(file.path,file);
    events.get('create')!(file);await engine.whenIdle();
    assert.equal((await engine.search(uiRequest('REQ-LIFE-1',5))).hits.length,0);
    assert.deepEqual((await engine.search(uiRequest('REQ-LIFE-2',5))).hits.map(hit=>hit.sourceId),['visible.md']);
    assert.ok(reads.length>0&&reads.every(path=>!path.startsWith('hidden/')));
    assert.equal(p.standalone,engine);assert.equal(lease.scope.current(),true);assert.equal(SyntheticWorker.instances.length,1);
  }finally{await f.cleanup();}
});

test('HS2 native scope change during startup enumeration retires the captured owner and recovers',async()=>{
  const f=await fixture(),p=f.plugin;
  let changed=false,previous:typeof p.standalone;
  const observed=deferredDrain();
  Object.assign(p.app.vault,{getMarkdownFiles:()=>{
    if(!changed){
      changed=true;previous=p.standalone;
      f.setNative(['fixture.md'],path=>path==='fixture.md');
      observed.release();
    }
    return [{path:'fixture.md'}];
  }});
  try{
    await p.onload();f.layout();await f.internal.initializing;
    // The reconciliation enumeration is asynchronous; wait for its exact
    // event rather than observing the settings queue before the event exists.
    await navigationWatchdog(observed.promise);
    await f.internal.settingsQueue;
    const engine=await nativeReady(f);
    assert.equal(changed,true);assert.ok(previous);assert.notEqual(engine,previous);
    assert.equal(engine.status().sources,0);
    assert.equal(SyntheticWorker.instances.length,2);
    assert.equal(SyntheticWorker.instances[0]!.terminated,true);
    assert.equal(f.nativeConfig.size,1);
  }finally{await f.cleanup();}
});

test('HS2 existing passive source seal is retired before a native abort listener can observe it',async()=>{
  const f=await fixture(),p=f.plugin;
  try{
    await p.onload();f.layout();await nativeReady(f);
    const seal=p.searchController.captureSourceAuthority();assert.ok(seal);
    const lease=nativeOwner(p).nativeExclusions! as unknown as {scope:{retirementSignal:AbortSignal}};
    let observed:boolean|undefined;
    lease.scope.retirementSignal.addEventListener('abort',()=>{observed=seal.retired;},{once:true});
    f.setNative(['fixture.md'],path=>path==='fixture.md');
    assert.equal(observed,true);
    assert.equal(seal.retired,true);
    await nativeReady(f);
    assert.equal(seal.retired,true);
  }finally{await f.cleanup();}
});
