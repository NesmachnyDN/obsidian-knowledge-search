/** Host-private source-only cache. No second index or implicit route admission. */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { opendir, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDigest, isRecord, StandaloneError, validVaultRelativePath } from './contracts';
import { privateIndexPath } from './source';
import { canonical, canonicalFrame, MAX_RESPONSE } from '../advanced/protocol';
import { parseExtractionFrame, type ExtractionConfig, type ExtractionProfile,
  type ExtractionReply, type ExtractionRequest,type RuntimeIdentity } from '../advanced/extraction-protocol';
import { verifyProvenance } from '../advanced/provenance';
import { readSource, type TrustedVaultRoot } from '../advanced/source';
import { AdvancedIngestRunner } from '../advanced/runner';
import { withPrivateDerivedDirectory } from '../advanced/private-directory';
import { strictFile, parseCanonical, persist, syncDirectory } from '../advanced/storage';

const SCHEMA='oks-p1-attachment-cache-v1';
const MAX_BYTES=16*1024*1024;
const MAX_ENTRIES=32;
export type AttachmentRoute=Readonly<{profileId:ExtractionProfile;sourceType:'pdf'|'docx'|'xlsx'|'pptx'|'archimate'|'csv'|'txt'}>;
export type AttachmentAuthority=Readonly<{current():boolean;allows(path:string):boolean}>;
export type AttachmentIdentity=Readonly<{schema:typeof SCHEMA;profileId:ExtractionProfile;
  optionsDigest:string;buildId:string;runtimeId:string}>;
export type CachedExtraction=Readonly<{sourceId:string;sha256:string;identity:AttachmentIdentity;reply:ExtractionReply}>;
export type AttachmentExtractor=Readonly<{extract(input:Readonly<{sourceId:string;sha256:string;profileId:ExtractionProfile}>):Promise<ExtractionReply>}>;
type Body={schema:typeof SCHEMA;rootId:string;entries:CachedExtraction[]};

export function attachmentRoute(path:string):AttachmentRoute|null{
  if(!validVaultRelativePath(path))return null;
  if(path.toLowerCase().endsWith('.pdf'))return {sourceType:'pdf',profileId:'docling-native-pdf-2.151.1'};
  if(path.toLowerCase().endsWith('.docx'))return {sourceType:'docx',profileId:'docling-docx-2.151.1'};
  if(path.toLowerCase().endsWith('.xlsx'))return {sourceType:'xlsx',profileId:'oks-xlsx-native-v1'};
  if(path.toLowerCase().endsWith('.pptx'))return {sourceType:'pptx',profileId:'oks-pptx-native-v1'};
  if(path.toLowerCase().endsWith('.archimate'))return {sourceType:'archimate',profileId:'oks-archimate-xml-v1'};
  if(path.toLowerCase().endsWith('.csv'))return {sourceType:'csv',profileId:'oks-csv-native-v1'};
  if(path.toLowerCase().endsWith('.txt'))return {sourceType:'txt',profileId:'oks-txt-native-v1'};
  return null;
}
export function runnerAttachmentExtractor(runner:AdvancedIngestRunner,config:ExtractionConfig,
  root:TrustedVaultRoot,deadlineMs?:number,identity?:RuntimeIdentity):AttachmentExtractor{
  return Object.freeze({extract:input=>runner.extract(config,root,input.sourceId,input.sha256,input.profileId,deadlineMs,identity)});
}
function current(authority:AttachmentAuthority,path:string):void{
  if(authority.current()!==true||authority.allows(path)!==true||authority.current()!==true)
    throw new StandaloneError('SOURCE_CHANGED');
}
function validIdentity(value:unknown):value is AttachmentIdentity{
  return isRecord(value)&&Object.keys(value).length===5&&value.schema===SCHEMA
    &&['docling-native-pdf-2.151.1','docling-docx-2.151.1','oks-xlsx-native-v1','oks-pptx-native-v1','oks-archimate-xml-v1','oks-csv-native-v1','oks-txt-native-v1'].includes(String(value.profileId))
    &&[value.optionsDigest,value.buildId,value.runtimeId].every(isDigest);
}
const corrupt=():never=>{throw new StandaloneError('INDEX_CORRUPT');};
const mac=(key:Buffer,body:Body):string=>createHmac('sha256',key).update(canonical(body)).digest('hex');
const absent=(e:unknown)=>((e as NodeJS.ErrnoException)?.code==='ENOENT');
async function boundedRead(path:string,max:number):Promise<Buffer|null>{
  const uid=process.getuid?.();if(uid===undefined)throw new StandaloneError('CACHE_PATH_REJECTED');
  try{return await strictFile(path,max,uid);}catch(e){if(absent(e))return null;throw e;}
}
async function inventory(dir:string):Promise<void>{
  const entries=await opendir(dir);let count=0;
  try{
    while(true){const entry=await entries.read();if(!entry)break;
      if(++count>8||!entry.isFile()||!['key','snapshot','write-lock'].includes(entry.name)
        &&!/^\.stage-[a-f0-9-]{36}$/.test(entry.name))corrupt();
    }
  }finally{await entries.close();}
}
function strictReply(root:TrustedVaultRoot,entry:CachedExtraction,bytes:Uint8Array):ExtractionReply{
  const req:ExtractionRequest={protocolVersion:5,requestId:entry.reply.requestId,operation:'extract',
    rootPath:root.path,scopeId:root.id,sourcePath:entry.sourceId,expectedSha256:entry.sha256,
    profileId:entry.identity.profileId,deadlineUnixMs:1};
  const reply=parseExtractionFrame(canonicalFrame(entry.reply,MAX_RESPONSE),req);
  verifyProvenance({...reply,chunks:[]},bytes);
  return reply;
}
function validateBody(value:unknown,rootId:string):Body{
  if(!isRecord(value)||Object.keys(value).length!==3||value.schema!==SCHEMA||value.rootId!==rootId
    ||!Array.isArray(value.entries)||value.entries.length>MAX_ENTRIES)return corrupt();
  const ids=new Set<string>();
  for(const entry of value.entries){
    if(!isRecord(entry)||Object.keys(entry).length!==4||typeof entry.sourceId!=='string'
      ||ids.has(entry.sourceId)||!isDigest(entry.sha256)||!validIdentity(entry.identity)
      ||attachmentRoute(entry.sourceId)?.profileId!==entry.identity.profileId
      ||!isRecord(entry.reply)||!['ok','partial','empty'].includes(String(entry.reply.status)))corrupt();
    ids.add(entry.sourceId as string);
  }
  return value as Body;
}
/** Single bounded authenticated snapshot, not an evidence authority. Key is
 * private to this local user/root; arbitrary same-user code remains trusted.
 * A crash-interrupted writer lock refuses further use until explicit recovery.
 * No failed/unsupported result is persisted as a reusable extraction. */
export class AttachmentExtractionCache{
  private busy=false;
  readonly dir:string;
  constructor(private readonly root:TrustedVaultRoot,pluginId:string){
    this.root=Object.freeze({...root});
    this.dir=join(dirname(privateIndexPath(root.path,root.id,pluginId)),'attachment-extraction');
  }
  private async load(dir:string):Promise<{key:Buffer;body:Body}>{
    let key=await boundedRead(join(dir,'key'),32);
    const bytes=await boundedRead(join(dir,'snapshot'),MAX_BYTES);
    if(!key){
      if(bytes)corrupt();
      key=randomBytes(32);await persist(join(dir,'key'),key);await syncDirectory(dir);
    }
    if(key.length!==32)corrupt();
    if(!bytes)return {key,body:{schema:SCHEMA,rootId:this.root.id,entries:[]}};
    const value=parseCanonical(bytes);
    if(!isRecord(value)||Object.keys(value).length!==2||!isDigest(value.mac))return corrupt();
    const body=validateBody(value.body,this.root.id);
    if(!timingSafeEqual(Buffer.from(value.mac,'hex'),Buffer.from(mac(key,body),'hex')))corrupt();
    return {key,body};
  }
  async resolveCurrent(path:string,identity:AttachmentIdentity,authority:AttachmentAuthority,
    extractor:AttachmentExtractor,cacheOnly=false):Promise<Readonly<{route:'cache'|'extract';value:CachedExtraction}>>{
    if(!validIdentity(identity)||attachmentRoute(path)?.profileId!==identity.profileId)
      throw new StandaloneError('INVALID_REQUEST');
    const exact=Object.freeze({...identity});
    if(this.busy)throw new StandaloneError('INDEX_LIMIT');
    this.busy=true;
    try{
      current(authority,path);
      const original=await readSource(this.root,path);current(authority,path);
      const result=await withPrivateDerivedDirectory(this.dir,this.root.path,async dir=>{
        current(authority,path);await inventory(dir);current(authority,path);
        // Exclusive, descriptor-anchored local writer; unknown owner is not removed.
        const lock=join(dir,'write-lock');await persist(lock,Buffer.from('owned'));
        try{
          const {key,body}=await this.load(dir);current(authority,path);
          const hit=body.entries.find(e=>e.sourceId===path&&e.sha256===original.sha256
            &&canonical(e.identity)===canonical(exact));
          const fresh=async()=>{current(authority,path);const actual=await readSource(this.root,path);
            current(authority,path);if(actual.sha256!==original.sha256)throw new StandaloneError('SOURCE_CHANGED');};
          if(hit){const reply=strictReply(this.root,hit,original.bytes);await fresh();
            return {route:'cache' as const,value:{...hit,reply}};}
          if(cacheOnly)throw new StandaloneError('INDEX_UNAVAILABLE');
          await fresh();
          const reply=await extractor.extract({sourceId:path,sha256:original.sha256,profileId:exact.profileId});
          current(authority,path);
          const candidate:CachedExtraction={sourceId:path,sha256:original.sha256,identity:exact,reply};
          const value:CachedExtraction={...candidate,reply:strictReply(this.root,candidate,original.bytes)};await fresh();
          if(!['ok','partial','empty'].includes(value.reply.status))return {route:'extract' as const,value};
          const next:Body={schema:SCHEMA,rootId:this.root.id,entries:
            [...body.entries.filter(e=>e.sourceId!==path),value]};
          if(next.entries.length>MAX_ENTRIES)throw new StandaloneError('INDEX_LIMIT');
          const payload=Buffer.from(canonical({body:next,mac:mac(key,next)}),'utf8');
          if(payload.length>MAX_BYTES)throw new StandaloneError('INDEX_LIMIT');
          const stage=join(dir,'.stage-'+randomUUID());
          try{await persist(stage,payload);await fresh();current(authority,path);
            await rename(stage,join(dir,'snapshot'));await syncDirectory(dir);await fresh();
          }finally{await unlink(stage).catch(e=>{if(!absent(e))throw e;});}
          return {route:'extract' as const,value};
        }finally{await unlink(lock);await syncDirectory(dir);}
      },true);
      current(authority,path);
      const final=await readSource(this.root,path);current(authority,path);
      if(final.sha256!==original.sha256)throw new StandaloneError('SOURCE_CHANGED');
      return result;
    }finally{this.busy=false;}
  }
}
