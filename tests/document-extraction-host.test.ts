/** Real isolated synthetic host check of the extraction-only route. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import { trustedVaultRoot } from '../plugin/src/advanced/source';
import { extractionProfile } from '../plugin/src/advanced/extraction-protocol';
import { sha } from '../plugin/src/advanced/protocol';
import { verifyProvenance } from '../plugin/src/advanced/provenance';
const enabled=process.env.OKS_P1_REAL_CGROUP==='1';
test('real PDF/DOCX extraction-only worker with no tokenizer and no provider',
  {skip:enabled?undefined:'requires explicitly configured offline runtime and real Linux user cgroup',timeout:60000},async()=>{
    const runner=new AdvancedIngestRunner();
    const vault=await mkdtemp(join(tmpdir(),'oks-p1-extraction-'));
    const config={enabled:true,entry:resolve('engine/document_extraction.py'),
      interpreter:process.env.OKS_P1_PYTHON??''};
    try {
      const root=await trustedVaultRoot(vault);
      for(const path of ['b11.pdf','b12.docx']){
        await copyFile(join('benchmarks/multiformat/fixtures-p1-documents',path),join(vault,path));
        const raw=await readFile(join(vault,path));
        const reply=await runner.extract(config,root,path,sha(raw),extractionProfile(path),20000);
        assert.ok(reply.status==='ok'||reply.status==='partial',String(reply.error));
        assert.ok(reply.source && reply.source.blocks.length>0);
        verifyProvenance({...reply,chunks:[]},raw);
        assert.equal(reply.source.sha256,sha(raw));
        assert.ok(reply.source.blocks.every(b=>b.locator.byteStart===null&&b.locator.byteEnd===null));
        assert.equal(runner.busy,false);
        assert.equal(runner.blocked,false);
      }
    } finally {await runner.stop();await rm(vault,{recursive:true,force:true});}
  });
