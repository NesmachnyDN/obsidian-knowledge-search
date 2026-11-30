/** Explicitly configured native attachment port to the common Standalone engine.
 * The caller owns the runtime/build admission and source-scope lease. */
import { hash, StandaloneError } from './contracts';
import { attachmentRoute, AttachmentExtractionCache, runnerAttachmentExtractor,
  type AttachmentAuthority, type AttachmentIdentity, type AttachmentExtractor } from './attachment-extraction';
import { attachmentDocument, type AttachmentSourceVersion } from './native-document';
import { canonical } from '../advanced/protocol';
import type { ExtractionConfig } from '../advanced/extraction-protocol';
import type { TrustedVaultRoot } from '../advanced/source';
import { AdvancedIngestRunner } from '../advanced/runner';

export type AttachmentPort=Readonly<{
  parse(path:string,raw:Uint8Array,authority:AttachmentAuthority,signal:AbortSignal):Promise<AttachmentSourceVersion>;
  verify(doc:AttachmentSourceVersion,raw:Uint8Array,authority:AttachmentAuthority):Promise<void>;
  close():Promise<void>;
}>;
export function createAttachmentPort(root:TrustedVaultRoot,pluginId:string,config:ExtractionConfig,
  buildId:string,runtimeId:string,runner=new AdvancedIngestRunner(),verified=false):AttachmentPort {
  const exact=Object.freeze({...config}),cache=new AttachmentExtractionCache(root,pluginId);
  let closed=false;
  const adapter=runnerAttachmentExtractor(runner,exact,root,undefined,verified?{buildId,runtimeId}:undefined);
  const identity=(path:string):AttachmentIdentity=>{
    const route=attachmentRoute(path);
    if(closed||!exact.enabled||!route)throw new StandaloneError('CAPABILITY_UNAVAILABLE');
    return {schema:'oks-p1-attachment-cache-v1',profileId:route.profileId,
      optionsDigest:hash('oks-p1-native-text-no-ocr-v1'),buildId,runtimeId};
  };
  const guard=(authority:AttachmentAuthority,signal?:AbortSignal):AttachmentAuthority=>({
    current:()=>!closed&&!signal?.aborted&&authority.current(),
    allows:path=>!closed&&!signal?.aborted&&authority.allows(path),
  });
  return Object.freeze({
    async parse(path,raw,authority,signal){
      const id=identity(path),live=guard(authority,signal);
      let stop:Promise<void>|undefined;
      const retire=()=>{stop??=runner.stop();void stop.catch(()=>{});};
      signal.addEventListener('abort',retire,{once:true});
      const extractor:AttachmentExtractor={extract:async input=>{
        if(!live.current()||!live.allows(path)||!live.current())throw new StandaloneError('SOURCE_CHANGED');
        return adapter.extract(input);
      }};
      try{
        const result=await cache.resolveCurrent(path,id,live,extractor);
        return attachmentDocument(result.value,root.id,raw);
      }finally{
        signal.removeEventListener('abort',retire);
        if(stop)await stop;
      }
    },
    async verify(doc,raw,authority){
      const id=identity(doc.sourceId);
      if(canonical(id)!==canonical(doc.attachmentIdentity))throw new StandaloneError('INDEX_INCOMPATIBLE');
      const result=await cache.resolveCurrent(doc.sourceId,id,guard(authority),{
        extract:async()=>{throw new StandaloneError('INDEX_UNAVAILABLE');}
      },true);
      if(canonical(attachmentDocument(result.value,root.id,raw))!==canonical(doc))
        throw new StandaloneError('EVIDENCE_INCOMPLETE');
    },
    async close(){closed=true;await runner.stop();},
  });
}

/** Production-host candidate: lazily admit actual local code and dependency
 * identity, without delaying Markdown startup or requiring OCR/tokenizer. */
export function createVerifiedAttachmentPort(root:TrustedVaultRoot,pluginId:string,
  config:ExtractionConfig,runner=new AdvancedIngestRunner()):AttachmentPort{
  const exact=Object.freeze({...config});
  let port:AttachmentPort|undefined,closed=false,failed=false;
  return Object.freeze({
    async parse(path,raw,authority,signal){
      if(closed||failed||signal.aborted||!authority.current()||!authority.allows(path))
        throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
      if(!port){
        let drain:Promise<void>|undefined;
        const retire=()=>{drain??=runner.stop();void drain.catch(()=>{});};
        signal.addEventListener('abort',retire,{once:true});
        try{
          const identity=await runner.verifyExtractionRuntime(exact);
          if(closed||signal.aborted||!authority.current()||!authority.allows(path))
            throw new StandaloneError('SOURCE_CHANGED');
          port=createAttachmentPort(root,pluginId,exact,identity.buildId,identity.runtimeId,runner,true);
        }catch(error){if(!signal.aborted&&!closed)failed=true;throw error;}
        finally{signal.removeEventListener('abort',retire);if(drain)await drain;}
      }
      return port.parse(path,raw,authority,signal);
    },
    async verify(doc,raw,authority){
      if(closed||!port)throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
      await port.verify(doc,raw,authority);
    },
    async close(){closed=true;if(port)await port.close();else await runner.stop();},
  });
}
