/** Real synthetic PDF/DOCX + canonical Markdown worker + one lexical generation. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,copyFile,readFile,writeFile,rm } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { BoundedVaultReader,privateIndexPath } from '../plugin/src/standalone/source';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { WorkerMarkdownParser } from '../plugin/src/standalone/worker';
import { syntheticNodeWorkerPort } from './helpers/browser-worker-port';
import { trustedVaultRoot } from '../plugin/src/advanced/source';
import { createAttachmentPort } from '../plugin/src/standalone/attachment-port';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import { hash,MIXED_SCHEMA,PROTOCOL,validateGeneration,type SearchRequest } from '../plugin/src/standalone/contracts';
import { verifySpan } from '../plugin/src/search/navigation';
import { captureHardSearchScope,HARD_SEARCH_SCOPE_VERSION } from '../plugin/src/standalone/hard-search-scope';
const enabled=process.env.OKS_P1_REAL_CGROUP==='1';
const request=(query:string):SearchRequest=>({protocolVersion:PROTOCOL,requestId:'synthetic',query,
  requestedMode:'lexical',matchMode:'literal',limit:50});
test('P1 mixed real documents: one generation, authentic locators, cache restart, lifecycle and failures',
  {skip:enabled?undefined:'requires explicitly configured offline runtime and real Linux cgroup',timeout:120000},async()=>{
    const base=await mkdtemp(join(tmpdir(),'oks-p1-unified-'));
    const vault=join(base,'vault'),xdg=join(base,'xdg');
    const previous=process.env.XDG_DATA_HOME;
    let engine:StandaloneEngine|undefined;
    const paths=['m11.md','m12.md','b11.pdf','b12.docx','b14.pdf','b15.docx'];
    const excluded='hidden.pdf';
    const leaseAbort=new AbortController();
    try{
      await mkdir(vault,{mode:0o700});await mkdir(xdg,{mode:0o700});process.env.XDG_DATA_HOME=xdg;
      for(const path of paths)await copyFile(join('benchmarks/multiformat/fixtures-p1-documents',path),join(vault,path));
      await copyFile(join(vault,'b11.pdf'),join(vault,excluded));
      const root=await trustedVaultRoot(vault);
      const scope=captureHardSearchScope({version:HARD_SEARCH_SCOPE_VERSION,excludedFolders:[],excludedFiles:[excluded]});
      const lease={...scope,current:()=>!leaseAbort.signal.aborted,retirementSignal:leaseAbort.signal};
      const runner=new AdvancedIngestRunner();
      let calls=0;
      const real=runner.extract.bind(runner);
      runner.extract=(...args)=>{calls++;assert.notEqual(args[2],excluded);return real(...args);};
      const open=async()=>{
        const reader=await BoundedVaultReader.openWithScope(vault,()=>[...paths,excluded],lease,true);
        const store=await GenerationStore.open(privateIndexPath(vault,reader.rootId,'synthetic'),reader.rootId);
        const parser=new WorkerMarkdownParser(resolve('.test-build/standalone-worker.js'),syntheticNodeWorkerPort);
        const port=createAttachmentPort(root,'synthetic',{enabled:true,entry:resolve('engine/document_extraction.py'),
          interpreter:process.env.OKS_P1_PYTHON??''},hash('fixture-build'),hash('fixture-runtime'),runner);
        const e=new StandaloneEngine(reader,store,parser,undefined,undefined,port);
        engine=e;await e.start();await e.whenIdle();return {e,store};
      };
      let {e,store}=await open();
      assert.equal(e.status().status,'ready',JSON.stringify(e.status()));
      assert.equal(calls,4);assert.equal(e.status().sources,6);
      const generation=(await store.load()).generation!;
      assert.equal(generation.schemaVersion,MIXED_SCHEMA);
      validateGeneration(generation,root.id);
      const mixed=await e.search(request('CIRCUIT-440'));
      assert.equal(mixed.status,'ok',JSON.stringify(mixed));
      assert.deepEqual([...new Set(mixed.hits.map(hit=>hit.sourceId))].sort(),['b11.pdf','b12.docx','m11.md']);
      assert.equal(new Set(mixed.hits.map(hit=>hit.indexGenerationId)).size,1);
      const md=mixed.hits.find(hit=>hit.sourceId==='m11.md')!;
      verifySpan(md,await readFile(join(vault,md.sourceId)));
      const pdf=(await e.search(request('АРХИВ-442'))).hits.find(hit=>hit.sourceId==='b11.pdf')!;
      assert.ok(pdf);const loc=pdf.sourceLocators[0]!;
      assert.equal(loc.locatorKind,'native');
      if(loc.locatorKind!=='native')throw Error('missing native PDF locator');
      assert.equal(loc.byteStart,null);assert.ok(loc.locations.some(p=>p.page===2));
      const cell=(await e.search(request('CELL-446'))).hits.find(hit=>hit.sourceId==='b12.docx')!;
      assert.ok(cell);assert.equal(cell.sourceLocators[0]!.byteStart,null);
      assert.equal((await e.search(request('impossible-negative-90909'))).hits.length,0);
      await assert.rejects(e.captureChatScope({mode:'vault-wide'},new AbortController().signal),/CAPABILITY_UNAVAILABLE/);
      await assert.rejects(e.captureDenseCorpus(['m11.md'],10,new AbortController().signal),/CAPABILITY_UNAVAILABLE/);
      assert.equal(calls,4,'retrieval may not invoke parser');
      await e.close();engine=undefined;
      ({e,store}=await open());
      assert.equal(e.status().status,'ready',JSON.stringify(e.status()));
      assert.equal(calls,4,'restart must reuse verified cache');
      assert.equal((await e.search(request('CIRCUIT-440'))).hits.length,mixed.hits.length);
      await writeFile(join(vault,'b11.pdf'),'%PDF-1.7\ninvalid synthetic');
      const stale=await e.search(request('АРХИВ-442'));
      assert.equal(stale.hits.some(hit=>hit.sourceId==='b11.pdf'),false);
      await e.whenIdle();
      const markdown=await e.search(request('NOTE-447'));
      assert.ok(markdown.hits.some(hit=>hit.sourceId==='m11.md'));
      assert.notEqual(markdown.status,'failed');
      await rm(join(vault,'b12.docx'));paths.splice(paths.indexOf('b12.docx'),1);e.changed('b12.docx');await e.whenIdle();
      assert.equal((await e.search(request('CELL-446'))).hits.length,0);
    }finally{
      try{await engine?.close();}finally{leaseAbort.abort();
        if(previous===undefined)delete process.env.XDG_DATA_HOME;else process.env.XDG_DATA_HOME=previous;
        await rm(base,{recursive:true,force:true});}
    }
  });
