/** Host-private source-only cache. No second index or implicit route admission. */
import { unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { canonical, canonicalFrame } from '../advanced/protocol';
import { parseExtractionFrame, EXTRACTION_MAX_RESPONSE, type ExtractionConfig, type ExtractionProfile,
  type ExtractionReply, type ExtractionRequest,type RuntimeIdentity } from '../advanced/extraction-protocol';
import { verifyProvenance } from '../advanced/provenance';
import { readAttachmentSource, type TrustedVaultRoot } from '../advanced/source';
import { AdvancedIngestRunner } from '../advanced/runner';
import { withPrivateDerivedDirectory } from '../advanced/private-directory';
import { persist, syncDirectory } from '../advanced/storage';
import { privateIndexPath } from './source';
import { sourceOnlyRoute, isExtractionProfile, type AttachmentRoute } from './document-formats';
import { isDigest, isRecord, StandaloneError, validVaultRelativePath } from './contracts';
import { AttachmentCacheStorage } from './attachment-cache-storage';
export type { AttachmentRoute } from './document-formats';

const IDENTITY_SCHEMA='oks-p1-attachment-cache-v1' as const;
export type AttachmentAuthority=Readonly<{current():boolean;allows(path:string):boolean}>;
export type AttachmentIdentity=Readonly<{schema:typeof IDENTITY_SCHEMA;profileId:ExtractionProfile;
  optionsDigest:string;buildId:string;runtimeId:string}>;
export type CachedExtraction=Readonly<{sourceId:string;sha256:string;identity:AttachmentIdentity;reply:ExtractionReply}>;
export type AttachmentExtractor=Readonly<{extract(input:Readonly<{sourceId:string;sha256:string;profileId:ExtractionProfile}>):Promise<ExtractionReply>}>;
const absent=(e:unknown)=>((e as NodeJS.ErrnoException)?.code==='ENOENT');
const corrupt=():never=>{throw new StandaloneError('INDEX_CORRUPT');};

export function attachmentRoute(path:string):AttachmentRoute|null{
  return validVaultRelativePath(path) ? sourceOnlyRoute(path) : null;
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
  return isRecord(value)&&Object.keys(value).length===5&&value.schema===IDENTITY_SCHEMA
    &&isExtractionProfile(value.profileId)&&[value.optionsDigest,value.buildId,value.runtimeId].every(isDigest);
}
function cached(value:unknown,path:string):CachedExtraction{
  if(!isRecord(value)||Object.keys(value).length!==4||value.sourceId!==path||!isDigest(value.sha256)
    ||!validIdentity(value.identity)||attachmentRoute(path)?.profileId!==value.identity.profileId
    ||!isRecord(value.reply)||!['ok','partial','empty'].includes(String(value.reply.status)))return corrupt();
  return value as CachedExtraction;
}
function strictReply(root:TrustedVaultRoot,entry:CachedExtraction,bytes:Uint8Array):ExtractionReply{
  const req:ExtractionRequest={protocolVersion:5,requestId:entry.reply.requestId,operation:'extract',
    rootPath:root.path,scopeId:root.id,sourcePath:entry.sourceId,expectedSha256:entry.sha256,
    profileId:entry.identity.profileId,deadlineUnixMs:1};
  const reply=parseExtractionFrame(canonicalFrame(entry.reply,EXTRACTION_MAX_RESPONSE),req);
  verifyProvenance({...reply,chunks:[]},bytes);
  return reply;
}

/** Authenticated per-source cache with a small manifest. Existing v1 monolithic
 * snapshots are deliberately diagnosed as incompatible derived state and must
 * be rebuilt once; extraction identity itself remains compatible. */
export class AttachmentExtractionCache{
  private busy=false;
  readonly dir:string;
  private readonly storage:AttachmentCacheStorage;
  constructor(private readonly root:TrustedVaultRoot,pluginId:string){
    this.root=Object.freeze({...root});
    this.dir=join(dirname(privateIndexPath(root.path,root.id,pluginId)),'attachment-extraction');
    this.storage=new AttachmentCacheStorage(root.id);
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
      const original=await readAttachmentSource(this.root,path);current(authority,path);
      const result=await withPrivateDerivedDirectory(this.dir,this.root.path,async dir=>{
        current(authority,path);
        const lock=join(dir,'write-lock');await persist(lock,Buffer.from('owned'));await syncDirectory(dir);
        try{
          await this.storage.initialize(dir);current(authority,path);
          const raw=await this.storage.load(dir,path);current(authority,path);
          const hit=raw===null?null:cached(raw,path);
          const fresh=async()=>{current(authority,path);const actual=await readAttachmentSource(this.root,path);
            current(authority,path);if(actual.sha256!==original.sha256)throw new StandaloneError('SOURCE_CHANGED');};
          if(hit&&hit.sha256===original.sha256&&canonical(hit.identity)===canonical(exact)){
            const reply=strictReply(this.root,hit,original.bytes);await fresh();
            return {route:'cache' as const,value:{...hit,reply}};
          }
          if(cacheOnly)throw new StandaloneError('INDEX_UNAVAILABLE');
          await fresh();
          const reply=await extractor.extract({sourceId:path,sha256:original.sha256,profileId:exact.profileId});
          current(authority,path);
          const candidate:CachedExtraction={sourceId:path,sha256:original.sha256,identity:exact,reply};
          const value:CachedExtraction={...candidate,reply:strictReply(this.root,candidate,original.bytes)};await fresh();
          if(!['ok','partial','empty'].includes(value.reply.status))return {route:'extract' as const,value};
          await this.storage.save(dir,path,value,async()=>{await fresh();current(authority,path);});
          await fresh();
          return {route:'extract' as const,value};
        }finally{
          await unlink(lock).catch(e=>{if(!absent(e))throw e;});
          await syncDirectory(dir);
        }
      },true);
      current(authority,path);
      const final=await readAttachmentSource(this.root,path);current(authority,path);
      if(final.sha256!==original.sha256)throw new StandaloneError('SOURCE_CHANGED');
      return result;
    }finally{this.busy=false;}
  }
}
