/** P1.3b formats must use the same projected-source and lexical generation path. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,rm,writeFile,unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoundedVaultReader } from '../plugin/src/standalone/source';
import { GenerationStore } from '../plugin/src/standalone/storage';
import { StandaloneEngine } from '../plugin/src/standalone/engine';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { attachmentDocument } from '../plugin/src/standalone/native-document';
import { canonical,sha,type IngestLocator,type IngestSource } from '../plugin/src/advanced/protocol';
import { hash,PROTOCOL,type EvidenceHit,type SearchRequest,type SearchResponse } from '../plugin/src/standalone/contracts';
import type { AttachmentPort } from '../plugin/src/standalone/attachment-port';
import type { AttachmentIdentity,CachedExtraction } from '../plugin/src/standalone/attachment-extraction';
import { captureHardSearchScope,HARD_SEARCH_SCOPE_VERSION } from '../plugin/src/standalone/hard-search-scope';

const formats=[
  ['book.xlsx','xlsx','oks-xlsx-native-v1','sheet:Budget!B2'],
  ['deck.pptx','pptx','oks-pptx-native-v1','slide:9001'],
  ['model.archimate','archimate','oks-archimate-xml-v1','id:element-1'],
  ['table.csv','csv','oks-csv-native-v1','row:2:col:3'],
  ['notes.txt','txt','oks-txt-native-v1','line:4'],
] as const;
const request=(query:string):SearchRequest=>({protocolVersion:PROTOCOL,requestId:'p13b',query,
  requestedMode:'lexical',matchMode:'literal',limit:20});
const native=(digest:string,order:number,item:string):IngestLocator=>({locatorKind:'native',sourceVersion:digest,
  blockOrder:order,byteStart:null,byteEnd:null,charStart:null,charEnd:null,lineStart:null,lineEnd:null,
  nativeItemRef:item,nativeRepresentation:'native-text',contentLayer:'body',locations:[],table:null,row:null,diagnostics:[]});
function projected(path:string,format:typeof formats[number][1],profile:typeof formats[number][2],raw:Uint8Array,item:string){
  const digest=hash(raw),text=`P13B-${format.toUpperCase()}-TOKEN`;
  const source:IngestSource={sourceId:path,vaultRelativePath:path,sha256:digest,sourceType:format,scopeId:'',profileId:profile,
    extractionStatus:'ok',properties:[],wikiLinks:[],diagnostics:[],pageCount:null,blocks:[{sourceId:path,sourceSha256:digest,
      blockId:sha(canonical([digest,profile,0,'cell',text])),order:0,kind:'cell',originalText:text,headings:[],wikiLinks:[],
      clause:null,textNature:'verbatim',locator:native(digest,0,item),cells:[]}]};
  return {digest,source};
}
test('P1.3b practical projected formats share lexical search and retire changed/deleted evidence',async()=>{
  const base=await mkdtemp(join(tmpdir(),'oks-p13b-'));
  let engine:StandaloneEngine|undefined;
  try{
    const paths=formats.map(([path])=>path);
    for(const [path,format] of formats)await writeFile(join(base,path),`initial ${format}`);
    const abort=new AbortController();
    const fixed=captureHardSearchScope({version:HARD_SEARCH_SCOPE_VERSION,excludedFolders:[],excludedFiles:[]});
    const reader=await BoundedVaultReader.openWithScope(base,()=>paths,{...fixed,current:()=>true,retirementSignal:abort.signal},true);
    const identity=(profileId:AttachmentIdentity['profileId']):AttachmentIdentity=>({schema:'oks-p1-attachment-cache-v1',profileId,
      optionsDigest:hash('options'),buildId:hash('build'),runtimeId:hash('runtime')});
    const port:AttachmentPort={
      async parse(path,raw){
        const route=formats.find(([candidate])=>candidate===path)!;
        const [,,profile,item]=route;const value=projected(path,route[1],profile,raw,item);
        value.source.scopeId=reader.rootId;
        const entry:CachedExtraction={sourceId:path,sha256:value.digest,identity:identity(profile),reply:{protocolVersion:5,
          requestId:'a'.repeat(48),operation:'extract',status:'ok',source:value.source,error:null}};
        return attachmentDocument(entry,reader.rootId,raw);
      },
      async verify(){},async close(){},
    };
    const store=await GenerationStore.open(join(base,'.index'),reader.rootId);
    engine=new StandaloneEngine(reader,store,{parse:async(path,raw,root)=>parseMarkdown(path,raw,root),close:async()=>{}},undefined,undefined,port);
    await engine.start();await engine.whenIdle();
    for(const [path,format,,item] of formats){
      const result:SearchResponse=await engine.search(request(`P13B-${format.toUpperCase()}-TOKEN`));
      const hit:EvidenceHit|undefined=result.hits.find((value:EvidenceHit)=>value.sourceId===path);
      assert.ok(hit,path);assert.equal(hit.sourceFormat,format);assert.equal(hit.attachmentStatus,'ok');
      const locator=hit.sourceLocators[0];assert.ok(locator&&locator.locatorKind==='native');
      assert.equal(locator.nativeItemRef,item);assert.equal(hit.sourceSha256,hash(await reader.read(path)));
    }
    await writeFile(join(base,'table.csv'),'changed csv');engine.changed('table.csv');await engine.whenIdle();
    assert.equal((await engine.search(request('P13B-CSV-TOKEN'))).hits.length,1);
    const changed=await engine.search(request('P13B-CSV-TOKEN'));assert.notEqual(changed.hits[0]?.sourceSha256,hash(Buffer.from('initial csv')));
    await unlink(join(base,'notes.txt'));paths.splice(paths.indexOf('notes.txt'),1);engine.changed('notes.txt');await engine.whenIdle();
    assert.equal((await engine.search(request('P13B-TXT-TOKEN'))).hits.length,0);
  }finally{try{await engine?.close();}finally{await rm(base,{recursive:true,force:true});}}
});
