import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SearchController,uiRequest} from '../plugin/src/search/controller';
import {hash,type EvidenceHit,type SearchResponse,type SearchRequest} from '../plugin/src/standalone/contracts';
import {type ChatScopeLease} from '../plugin/src/standalone/engine';
import {parseMarkdown} from '../plugin/src/standalone/markdown';
import {type ProviderConfig} from '../plugin/src/ai/contracts';

const generation=hash('chat-scoped-retrieval'),root=hash('synthetic-root');
const selector={mode:'vault-wide'} as const;
const request={requestId:'turn',query:'synthetic',limit:1};
const doc=parseMarkdown('fixture.md',Buffer.from('synthetic evidence\n'),root);
const block=doc.blocks[0]!;
const hit:EvidenceHit={sourceId:doc.sourceId,sourceSha256:doc.sha256,originalExcerpt:block.originalText,
  sourceLocators:[block.locator],rank:1,lexicalRank:1,retrievalMode:'lexical',indexGenerationId:generation,
  score:1,headings:[],wikiLinks:[],properties:[]};
const response=(requestId='turn'):SearchResponse=>({protocolVersion:2,requestId,requestedMode:'lexical',executedMode:'lexical',
  status:'ok',error:null,indexGenerationId:generation,hits:[structuredClone(hit)],staleSourceCount:0,
  capabilityReadiness:{lexical:'ready',dense:'unavailable'}});
const status=()=>({status:'ready' as const,generationId:generation,sources:1,records:1,busy:false,error:null,maintenanceWarning:null});
const deferred=<T>()=>{let resolve!: (value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};};
const error=(code:string)=>({apiVersion:1,ok:false,error:code});
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
const lease=(patch:Partial<ChatScopeLease>={}):ChatScopeLease=>({
  snapshot:{selector,rootId:root,generationId:generation,sources:[{sourceId:doc.sourceId,sourceSha256:doc.sha256}],
    coverage:{eligible:1,excluded:0,partial:0,unsupported:'unknown'}},
  current:()=>true,verify:async()=>{},search:async req=>response(req.requestId),...patch});
const engine=(captureChatScope?:(value:unknown,signal:AbortSignal)=>Promise<ChatScopeLease>)=>({
  search:async(req:SearchRequest)=>response(req.requestId),status,cancel:()=>true,resume:()=>{},rebuild:()=>{},captureChatScope});
import { reply, generationFixture, generated } from './helpers/scoped-chat-fixture';

test('06H.2-A2b1: admission validates before capture, preserves one physical slot and exact cancel capability',async()=>{
  const c=new SearchController(async()=>{});
  try {
    c.attach(engine());
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('CAPABILITY_UNAVAILABLE'));
    const capture=deferred<ChatScopeLease>();let calls=0,signal:AbortSignal|undefined;
    c.attach(engine(async(_value,s)=>{calls++;signal=s;return capture.promise;}));
    assert.deepEqual(await c.startScopedChatRetrieval({mode:'selected',kind:'files',sourceIds:[{}]},request).result,error('SCOPE_INVALID'));
    assert.deepEqual(await c.startScopedChatRetrieval(selector,{...request,scope:['fixture.md']}).result,error('INVALID_REQUEST'));
    const first=c.startScopedChatRetrieval(selector,request);
    const blocked=c.startScopedChatRetrieval(selector,request);
    assert.deepEqual(await blocked.result,error('BUSY'));blocked.cancel();
    assert.equal(signal?.aborted,false);
    first.cancel();
    assert.deepEqual(await first.result,error('CANCELLED'));assert.equal(signal?.aborted,true);
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    capture.resolve(lease());await flush();
    const next=c.startScopedChatRetrieval(selector,request);first.cancel();
    assert.equal((await next.result).ok,true);assert.equal(calls,2);
  } finally {c.dispose();}
});

test('06H.2-A2b1: basic search supersedes chat immediately, drain does not block offline search',async()=>{
  const c=new SearchController(async()=>{}),capture=deferred<ChatScopeLease>();
  try {
    c.attach(engine(async()=>capture.promise));
    const turn=c.startScopedChatRetrieval(selector,request);
    const ordinary=await c.search(uiRequest('ordinary',1));
    assert.equal(ordinary.ok,true);
    assert.deepEqual(await turn.result,error('SUPERSEDED'));
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    capture.resolve(lease());await flush();
    assert.equal(c.snapshot().response?.hits.length,1);
    assert.equal((await c.startScopedChatRetrieval(selector,request).result).ok,true);
  } finally {c.dispose();}
});

test('06H.2-A2b1: capture/search/verify retirement and terminal seal precede abort callbacks',async()=>{
  for(const boundary of ['capture','search','verify'] as const){
    const c=new SearchController(async()=>{}),gate=deferred<void>(),entered=deferred<void>();
    let signal:AbortSignal|undefined,reentered:ReturnType<SearchController['startScopedChatRetrieval']>|undefined;
    const hold=async(name:typeof boundary)=>{if(name===boundary){entered.resolve();await gate.promise;}};
    try {
      c.attach(engine(async(_value,s)=>{signal=s;s.addEventListener('abort',()=>{reentered=c.startScopedChatRetrieval(selector,request);});
        await hold('capture');return lease({search:async()=>{await hold('search');return response();},verify:async()=>hold('verify')});}));
      const turn=c.startScopedChatRetrieval(selector,request);await entered.promise;
      c.sealTerminal();
      assert.equal(signal?.aborted,false);assert.deepEqual(await turn.result,error('SUPERSEDED'));
      c.dispose();assert.equal(signal?.aborted,true);assert.deepEqual(await reentered?.result,error('DISABLED'));
      gate.resolve();await flush();
    } finally {gate.resolve();c.dispose();}
  }
});

test('06H.2-A2b1: generation preview and chat are mutually exclusive without consuming foreign consent',async()=>{
  const config:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>config,scopeId:()=>root,verify:async()=>{}});
  const gate=deferred<ChatScopeLease>();
  try{
    c.attach(engine(async()=>gate.promise));await c.search(uiRequest('synthetic',1));
    const preview=c.prepareGeneration('fixture');
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    assert.equal(c.snapshot().response?.hits.length,1);
    c.cancelGeneration();
    const turn=c.startScopedChatRetrieval(selector,request);
    assert.throws(()=>c.prepareGeneration('fixture'),{message:'BUSY'});
    await assert.rejects(c.generationConfirmed(preview,'synthetic'),{message:'BUSY'});
    gate.resolve(lease());assert.equal((await turn.result).ok,true);
    assert.equal(c.prepareGeneration('fixture').role,'generation');
  }finally{gate.resolve(lease());c.dispose();}
});

test('06H.2-A2b1: settings/source drift and elapsed deadlines fail closed',async t=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const gate=deferred<ChatScopeLease>(),c=new SearchController(async()=>{},undefined,undefined,undefined,
    {config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
  try{
    c.attach(engine(async()=>gate.promise));
    const turn=c.startScopedChatRetrieval(selector,request);
    cfg.identity.revision='v2';gate.resolve(lease());
    assert.deepEqual(await turn.result,error('SCOPE_CHANGED'));
    const pending=deferred<ChatScopeLease>();c.attach(engine(async()=>pending.promise));
    const start=Date.now();t.mock.method(Date,'now',()=>start);
    const expired=c.startScopedChatRetrieval(selector,request);
    t.mock.method(Date,'now',()=>start+31000);
    pending.resolve(lease());assert.deepEqual(await expired.result,error('TIMEOUT'));
  }finally{c.dispose();}
});

test('06H.2-A2b1: failed physical abort preserves scoped retirement fault until explicit rebuild; Basic stays independent',async t=>{
  const c=new SearchController(async()=>{}),capture=deferred<ChatScopeLease>();
  let signal:AbortSignal|undefined;
  try{
    c.attach(engine(async(_value,s)=>{signal=s;return capture.promise;}));
    const turn=c.startScopedChatRetrieval(selector,request);
    const abort=t.mock.method(AbortController.prototype,'abort',()=>{throw new Error('synthetic fault');});
    turn.cancel();
    assert.deepEqual(await turn.result,error('CANCELLED'));assert.equal(signal?.aborted,false);
    assert.equal((await c.search(uiRequest('synthetic',1))).ok,true);
    assert.equal(c.sharedAuthorityTransition(),true);
    assert.throws(()=>c.assertSourceRetirementSettled(),/INTERNAL_FAILURE/);
    assert.equal((await c.startScopedChatRetrieval(selector,request).result).ok,false);
    abort.mock.restore();
    assert.equal(c.control('rebuild').ok,true);
    assert.equal(signal?.aborted,true);
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    capture.resolve(lease());await flush();
    assert.equal((await c.search(uiRequest('synthetic',1))).ok,true);
  }finally{capture.resolve(lease());c.dispose();}
});

test('06H.2-A2b1: reserve ownership before config and engine callbacks can reenter',async()=>{
  let nested:ReturnType<SearchController['startScopedChatRetrieval']>|undefined;
  let c:SearchController;
  const config=()=>{nested=c.startScopedChatRetrieval(selector,request);return {state:'disabled' as const};};
  c=new SearchController(async()=>{},undefined,undefined,undefined,{config,scopeId:()=>root,verify:async()=>{}});
  try{
    c.attach(engine(async()=>lease()));
    assert.equal((await c.startScopedChatRetrieval(selector,request).result).ok,true);
    assert.deepEqual(await nested?.result,error('BUSY'));
    const capture=deferred<ChatScopeLease>();
    c.attach(engine(async()=>capture.promise));
    const turn=c.startScopedChatRetrieval(selector,request);
    c.beginRuntimeSettingsChange(undefined,false);
    assert.deepEqual(await turn.result,error('SUPERSEDED'));
    c.endRuntimeSettingsChange();
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    capture.resolve(lease());await flush();
  }finally{c.dispose();}
});

test('06H.2-A2b1: source invalidation retires all three held boundaries before physical abort and drain',async()=>{
  for(const boundary of ['capture','search','verify'] as const){
    const c=new SearchController(async()=>{}),gate=deferred<void>(),entered=deferred<void>();
    let signal:AbortSignal|undefined,calls=0,revokedAtAbort=false,sourceRetired=false;
    let nested:ReturnType<SearchController['startScopedChatRetrieval']>|undefined;
    const initial=c.sourceAuthorityRevision();
    const hold=async(name:typeof boundary)=>{if(name===boundary){entered.resolve();await gate.promise;}};
    try{
      c.attach(engine(async(_value,s)=>{
        calls++;signal=s;
        s.addEventListener('abort',()=>{
          revokedAtAbort=!c.sourceAuthorityCurrent(initial);
          nested=c.startScopedChatRetrieval(selector,request);
        });
        await hold('capture');
        return lease({search:async()=>{await hold('search');return response();},verify:async()=>hold('verify')});
      }));
      const turn=c.startScopedChatRetrieval(selector,request);await entered.promise;
      c.invalidateSource([()=>{sourceRetired=true;}]);
      assert.equal(c.sourceAuthorityCurrent(initial),false);
      assert.deepEqual(await turn.result,error('SUPERSEDED'));
      assert.equal(signal?.aborted,true);assert.equal(revokedAtAbort,true);assert.equal(sourceRetired,true);
      assert.equal((await nested?.result)?.ok,false);
      assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
      assert.equal(calls,1);gate.resolve();await flush();
      assert.deepEqual(await turn.result,error('SUPERSEDED'));
      assert.equal(c.snapshot().response,null);
      assert.equal((await c.startScopedChatRetrieval(selector,request).result).ok,true);
      assert.equal(calls,2);
    }finally{gate.resolve();c.dispose();}
  }
});

test('06H.2-A2b2a: retained owner keeps shared admission and detached evidence after retrieval',async()=>{
  const c=new SearchController(async()=>{}),other=new SearchController(async()=>{});
  let verifies=0, captures=0;
  try{
    c.attach(engine(async()=>{captures++;return lease({verify:async()=>{verifies++;}});}));
    other.attach(engine(async()=>lease()));
    const session=c.openRetainedChatSession(),second=c.openRetainedChatSession(),foreign=other.openRetainedChatSession();
    const first=c.startRetainedChatTurn(session,selector,request);
    const result=await first.result;
    assert.equal(result.ok,true);
    if(!result.ok)throw Error('expected verified response');
    result.value.hits[0]!.originalExcerpt='mutated detached response';
    assert.deepEqual(await c.startRetainedChatTurn(second,selector,request).result,error('BUSY'));
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    assert.deepEqual(await c.startRetainedChatTurn(foreign,selector,request).result,error('SUPERSEDED'));
    assert.deepEqual(await other.readRetainedChatTurn(session,first.owner),error('SUPERSEDED'));
    assert.deepEqual(await c.readRetainedChatTurn(second,first.owner),error('SUPERSEDED'));
    assert.deepEqual(await c.readRetainedChatTurn(session,structuredClone(first.owner)),error('SUPERSEDED'));
    c.cancelRetainedChatTurn(second,first.owner);
    assert.throws(()=>c.prepareGeneration('fixture'),{message:'BUSY'});
    const view=await c.readRetainedChatTurn(session,first.owner);
    assert.equal(view.ok,true);
    if(!view.ok)throw Error('expected verified view');
    assert.equal(view.value.response.hits[0]!.originalExcerpt,hit.originalExcerpt);
    assert.equal(view.value.scope.coverage.eligible,1);
    view.value.scope.sources.length=0;
    const again=await c.readRetainedChatTurn(session,first.owner);
    assert.equal(again.ok&&again.value.scope.sources.length,1);
    assert.equal(verifies,3);assert.equal(captures,1);
    c.cancelRetainedChatTurn(session,first.owner);
    assert.deepEqual(await c.readRetainedChatTurn(session,first.owner),error('SUPERSEDED'));
    const next=c.startRetainedChatTurn(session,selector,request);
    c.cancelRetainedChatTurn(session,first.owner);
    assert.equal((await next.result).ok,true);
    c.closeRetainedChatSession(session);
    assert.deepEqual(await c.readRetainedChatTurn(session,next.owner),error('SUPERSEDED'));
    assert.deepEqual(await c.startRetainedChatTurn(session,selector,request).result,error('SUPERSEDED'));
    assert.equal((await c.startRetainedChatTurn(second,selector,request).result).ok,true);
  }finally{c.dispose();other.dispose();}
});

test('06H.2-A2b2a: owner retirement fences reentrant callbacks and retains physical verification drain',async()=>{
  const c=new SearchController(async()=>{}),entered=deferred<void>(),gate=deferred<void>();
  const session=c.openRetainedChatSession(),nextSession=c.openRetainedChatSession();
  let checks=0,signal:AbortSignal|undefined;
  let reentry:ReturnType<SearchController['startRetainedChatTurn']>|undefined;
  try{
    c.attach(engine(async(_selector,s)=>{
      signal=s;
      s.addEventListener('abort',()=>{reentry=c.startRetainedChatTurn(nextSession,selector,request);});
      return lease({verify:async()=>{if(++checks===2){entered.resolve();await gate.promise;}}});
    }));
    const turn=c.startRetainedChatTurn(session,selector,request);assert.equal((await turn.result).ok,true);
    const reading=c.readRetainedChatTurn(session,turn.owner);await entered.promise;
    assert.deepEqual(await c.readRetainedChatTurn(session,turn.owner),error('BUSY'));
    c.cancelRetainedChatTurn(session,turn.owner);
    assert.deepEqual(await reading,error('CANCELLED'));
    assert.equal(signal?.aborted,true);
    assert.deepEqual(await reentry?.result,error('BUSY'));
    assert.deepEqual(await c.startRetainedChatTurn(nextSession,selector,request).result,error('BUSY'));
    assert.equal((await c.search(uiRequest('ordinary',1))).ok,true);
    gate.resolve();await flush();
    assert.equal((await c.startRetainedChatTurn(nextSession,selector,request).result).ok,true);
  }finally{gate.resolve();c.dispose();}
});

test('06H.2-A2b2a: drift, elapsed deadline and terminal sealing retire retained rights',async t=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  let verifies=0,networkVerifies=0,signal:AbortSignal|undefined;
  const c=new SearchController(async()=>{},undefined,undefined,undefined,
    {config:()=>cfg,scopeId:()=>root,verify:async()=>{networkVerifies++;}});
  try{
    c.attach(engine(async(_selector,s)=>{signal=s;return lease({verify:async()=>{verifies++;}});}));
    const session=c.openRetainedChatSession();
    const first=c.startRetainedChatTurn(session,selector,request);assert.equal((await first.result).ok,true);
    cfg.identity.revision='v2';
    assert.deepEqual(await c.readRetainedChatTurn(session,first.owner),error('SCOPE_CHANGED'));
    assert.equal(verifies,1);assert.equal(signal?.aborted,true);
    const second=c.startRetainedChatTurn(session,selector,request);assert.equal((await second.result).ok,true);
    c.invalidateSource([]);
    assert.deepEqual(await c.readRetainedChatTurn(session,second.owner),error('SUPERSEDED'));
    const third=c.startRetainedChatTurn(session,selector,request);assert.equal((await third.result).ok,true);
    c.attach(engine(async()=>lease()));
    assert.deepEqual(await c.readRetainedChatTurn(session,third.owner),error('SUPERSEDED'));
    const start=Date.now();t.mock.method(Date,'now',()=>start);
    const fourth=c.startRetainedChatTurn(session,selector,request);assert.equal((await fourth.result).ok,true);
    t.mock.method(Date,'now',()=>start+31000);
    assert.deepEqual(await c.readRetainedChatTurn(session,fourth.owner),error('TIMEOUT'));
    t.mock.restoreAll();
    const fifth=c.startRetainedChatTurn(session,selector,request);assert.equal((await fifth.result).ok,true);
    c.sealTerminal();
    assert.deepEqual(await c.readRetainedChatTurn(session,fifth.owner),error('SUPERSEDED'));
    assert.deepEqual(await c.startRetainedChatTurn(session,selector,request).result,error('DISABLED'));
    assert.throws(()=>c.openRetainedChatSession(),{message:'DISABLED'});
    assert.equal(networkVerifies,0);
  }finally{c.dispose();}
});

test('06H.2-A2b2a: sessions bounded and failed retirement blocks fresh admission',async t=>{
  const c=new SearchController(async()=>{});let signal:AbortSignal|undefined;
  try{
    c.attach(engine(async(_selector,s)=>{signal=s;return lease();}));
    const sessions=Array.from({length:4},()=>c.openRetainedChatSession());
    assert.throws(()=>c.openRetainedChatSession(),{message:'LIMIT_EXCEEDED'});
    c.closeRetainedChatSession(sessions[3]!);
    const other=c.openRetainedChatSession();
    const turn=c.startRetainedChatTurn(sessions[0]!,selector,request);assert.equal((await turn.result).ok,true);
    const abort=t.mock.method(AbortController.prototype,'abort',()=>{throw Error('synthetic fault');});
    c.cancelRetainedChatTurn(sessions[0]!,turn.owner);
    assert.equal(signal?.aborted,false);
    assert.deepEqual(await c.readRetainedChatTurn(sessions[0]!,turn.owner),error('SUPERSEDED'));
    assert.equal((await c.startRetainedChatTurn(other,selector,request).result).ok,false);
    abort.mock.restore();
    assert.equal(c.control('rebuild').ok,true);
    assert.equal(signal?.aborted,true);
    assert.equal((await c.startRetainedChatTurn(other,selector,request).result).ok,true);
  }finally{c.dispose();}
});

test('06H.2-A2b2b1: credential epochs are host-local, replace same input and revoke on clear/retirement',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const port={config:()=>cfg,scopeId:()=>root,verify:async()=>{throw Error('unexpected generation');}};
  const c=new SearchController(async()=>{},undefined,undefined,undefined,port),other=new SearchController(async()=>{},undefined,undefined,undefined,port);
  try{
    c.attach(engine(async()=>lease()));other.attach(engine(async()=>lease()));
    const session=c.openRetainedChatSession(),foreign=other.openRetainedChatSession();
    const turn=c.startRetainedChatTurn(session,selector,request),second=other.startRetainedChatTurn(foreign,selector,request);
    assert.equal((await turn.result).ok,true);assert.equal((await second.result).ok,true);
    const authority=(c as unknown as {generationCredential:import('../plugin/src/ai/generation-credential').GenerationCredentialAuthority}).generationCredential;
    const binding=(await import('../plugin/src/ai/disclosure')).configDigest('generation',cfg);
    const a=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic-token');
    const b=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic-token');
    assert.equal(a.hostId,b.hostId);assert.ok(b.epoch>a.epoch);
    assert.equal(authority.current(turn.owner,binding,a),false);
    assert.equal(authority.current(turn.owner,binding,b),true);
    assert.equal(authority.current({},binding,b),false);
    assert.equal(authority.current(turn.owner,'wrong',b),false);
    const x=await other.bindRetainedGenerationCredential(foreign,second.owner,'synthetic-token');
    assert.notEqual(x.hostId,a.hostId);
    assert.deepEqual(Object.keys(a).sort(),['epoch','hostId']);
    await assert.rejects(c.bindRetainedGenerationCredential(foreign,turn.owner,'synthetic-token'),{message:'CANCELLED'});
    await assert.rejects(c.bindRetainedGenerationCredential(session,{},'synthetic-token'),{message:'CANCELLED'});
    await assert.rejects(c.bindRetainedGenerationCredential(session,turn.owner,'bad\n'),{message:'UNAUTHENTICATED'});
    c.clearRetainedGenerationCredential(session,turn.owner);
    const d=await c.bindRetainedGenerationCredential(session,turn.owner,'different-token');
    assert.ok(d.epoch>b.epoch);
    assert.equal(authority.current(turn.owner,binding,d),true);
    assert.equal(JSON.stringify(authority).includes('different-token'),false);
    assert.equal(JSON.stringify(c.snapshot()).includes('different-token'),false);
    assert.throws(()=>c.prepareGeneration('fixture'),{message:'BUSY'});
    c.cancelRetainedChatTurn(session,turn.owner);
    assert.equal(authority.current(turn.owner,binding,d),false);
    await assert.rejects(c.bindRetainedGenerationCredential(session,turn.owner,'synthetic-token'),{message:'CANCELLED'});
    assert.equal((await c.search(uiRequest('offline',1))).ok,true);
  }finally{c.dispose();other.dispose();}
});

test('06H.2-A2b2b1: outstanding resolver is logically revoked before abort, late results never bind',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  for(const action of ['clear','replace','source','unload','config'] as const){
    const pending=deferred<string|null>();let signal:AbortSignal|undefined,calls=0;
    const c=new SearchController(async()=>{},undefined,undefined,undefined,
      {config:()=>cfg,scopeId:()=>root,verify:async()=>{throw Error('unexpected generation');}},undefined,
      {resolve:async(role,config,s)=>{assert.equal(role,'generation');assert.equal(config.identity.revision,cfg.identity.revision);calls++;signal=s;return pending.promise;}});
    try{
      c.attach(engine(async()=>lease()));
      const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
      assert.equal((await turn.result).ok,true);
      const work=c.resolveRetainedGenerationCredential(session,turn.owner);
      const rejected=assert.rejects(work,{message:'CANCELLED'});
      assert.equal(calls,1);
      if(action==='clear')c.clearRetainedGenerationCredential(session,turn.owner);
      if(action==='replace')await assert.rejects(c.bindRetainedGenerationCredential(session,turn.owner,'new-token'),{message:'BUSY'});
      if(action==='source')c.invalidateSource([]);
      if(action==='unload')c.dispose();
      if(action==='config')cfg.identity.revision='v2';
      if(action!=='config'){await rejected;assert.equal(signal?.aborted,true);}
      pending.resolve('late-token');await rejected;await flush();
      await assert.rejects(c.bindRetainedGenerationCredential(session,turn.owner,'new-token'),{message:'CANCELLED'});
      assert.equal(JSON.stringify(c.snapshot()).includes('late-token'),false);
      if(action!=='unload')assert.equal((await c.search(uiRequest('offline',1))).ok,true);
    }finally{pending.resolve(null);cfg.identity.revision='v1';c.dispose();}
  }
});

test('06H.2-A2b2b1: trusted resolver success, absent resolver and expiry fail closed',async t=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const port={config:()=>cfg,scopeId:()=>root,verify:async()=>{}};
  const pending=deferred<string|null>();let calls=0;
  const c=new SearchController(async()=>{},undefined,undefined,undefined,port,undefined,
    {resolve:async()=>++calls===1?'resolved-token':pending.promise});
  const other=new SearchController(async()=>{},undefined,undefined,undefined,port);
  try{
    c.attach(engine(async()=>lease()));other.attach(engine(async()=>lease()));
    const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
    const foreign=other.openRetainedChatSession(),otherTurn=other.startRetainedChatTurn(foreign,selector,request);
    assert.equal((await turn.result).ok,true);assert.equal((await otherTurn.result).ok,true);
    await assert.rejects(other.resolveRetainedGenerationCredential(foreign,otherTurn.owner),{message:'NOT_READY'});
    const stamp=await c.resolveRetainedGenerationCredential(session,turn.owner);
    assert.equal(typeof stamp.epoch,'number');assert.equal(JSON.stringify(c.snapshot()).includes('resolved-token'),false);
    const start=Date.now();t.mock.method(Date,'now',()=>start);
    const work=c.resolveRetainedGenerationCredential(session,turn.owner);
    const rejected=assert.rejects(work,{message:'TIMEOUT'});
    t.mock.method(Date,'now',()=>start+31000);pending.resolve('expired-token');await rejected;
    assert.equal(JSON.stringify(c.snapshot()).includes('expired-token'),false);
  }finally{pending.resolve(null);c.dispose();other.dispose();}
});

test('06H.2-A2b2b1: exact attempt completion, terminal seal and overflow arithmetic',async()=>{
  const {GenerationCredentialAuthority,nextCredentialEpoch}=await import('../plugin/src/ai/generation-credential');
  const authority=new GenerationCredentialAuthority(),owner={},other={};
  const first=authority.begin(owner,'config'),second=authority.begin(owner,'config');
  assert.throws(()=>authority.complete(first,'synthetic'),{message:'CANCELLED'});
  const stamp=authority.complete(second,'synthetic');
  authority.revoke(other);assert.equal(authority.current(owner,'config',stamp),true);
  assert.throws(()=>authority.complete(second,'synthetic'),{message:'CANCELLED'});
  authority.seal();assert.equal(authority.current(owner,'config',stamp),false);
  assert.throws(()=>authority.begin(owner,'config'),{message:'NOT_READY'});
  assert.equal(nextCredentialEpoch(Number.MAX_SAFE_INTEGER-1),Number.MAX_SAFE_INTEGER);
  for(const epoch of [Number.MAX_SAFE_INTEGER,Infinity,-1,0.5])assert.throws(()=>nextCredentialEpoch(epoch),{message:'NOT_READY'});
});

test('06H.2-A2b2b1: resolver reentry cannot bind or admit a second turn before drain',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const pending=deferred<string|null>();
  let c:SearchController,session:object,owner:object,reentered:Promise<unknown>|undefined;
  let admitted:ReturnType<SearchController['startRetainedChatTurn']>|undefined;
  c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}},undefined,
    {resolve:async(_role,_config,signal)=>{
      signal.addEventListener('abort',()=>{
        reentered=assert.rejects(c.bindRetainedGenerationCredential(session,owner,'reentrant'),{message:'CANCELLED'});
        admitted=c.startRetainedChatTurn(session,selector,request);
      });
      return pending.promise;
    }});
  try{
    c.attach(engine(async()=>lease()));session=c.openRetainedChatSession();
    const turn=c.startRetainedChatTurn(session,selector,request);owner=turn.owner;
    assert.equal((await turn.result).ok,true);
    const rejected=assert.rejects(c.resolveRetainedGenerationCredential(session,owner),{message:'CANCELLED'});
    c.clearRetainedGenerationCredential(session,owner);
    await rejected;await reentered;
    assert.deepEqual(await admitted?.result,error('BUSY'));
    assert.deepEqual(await c.startRetainedChatTurn(session,selector,request).result,error('BUSY'));
    pending.resolve('late');await flush();
    assert.equal((await c.startRetainedChatTurn(session,selector,request).result).ok,true);
  }finally{pending.resolve(null);c.dispose();}
});

test('06H.2-A2b2b1: every changed resolver configuration/scope invalidates the old epoch before commit',async()=>{
  for(const field of ['model','revision','origin','scope','limits'] as const){
    const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
      identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
    const pending=deferred<string|null>();let scope=root,signal:AbortSignal|undefined;
    const c=new SearchController(async()=>{},undefined,undefined,undefined,
      {config:()=>cfg,scopeId:()=>scope,verify:async()=>{}},undefined,
      {resolve:async(_role,_cfg,s)=>{signal=s;return pending.promise;}});
    try{
      c.attach(engine(async()=>lease()));
      const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
      assert.equal((await turn.result).ok,true);
      const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'previous');
      const authority=(c as unknown as {generationCredential:import('../plugin/src/ai/generation-credential').GenerationCredentialAuthority}).generationCredential;
      const digest=(await import('../plugin/src/ai/disclosure')).configDigest('generation',cfg);
      const result=assert.rejects(c.resolveRetainedGenerationCredential(session,turn.owner),{message:'CANCELLED'});
      assert.equal(authority.current(turn.owner,digest,stamp),false);
      if(field==='model')cfg.identity.model='changed';
      if(field==='revision')cfg.identity.revision='v2';
      if(field==='origin')cfg.origin='http://127.0.0.1:2';
      if(field==='scope')scope=hash('different-root');
      if(field==='limits')cfg.limits.maxOutputTokens=64;
      pending.resolve('late-token');await result;await flush();
      assert.equal(signal?.aborted,true);
      await assert.rejects(c.bindRetainedGenerationCredential(session,turn.owner,'new-token'),{message:'CANCELLED'});
      assert.equal(authority.current(turn.owner,digest,stamp),false);
    }finally{pending.resolve(null);c.dispose();}
  }
});

test('06H.2-A2b2c: retained chat sends only separately attested exact question and evidence once',async()=>{
  let calls=0,authorization='',received:unknown;
  await generationFixture(async cfg=>{
    const port={config:()=>cfg,scopeId:()=>root,verify:async(candidate:EvidenceHit)=>assert.deepEqual(candidate,hit)};
    const c=new SearchController(async()=>{},undefined,undefined,undefined,port);
    try {
      c.attach(engine(async()=>lease()));const session=c.openRetainedChatSession();
      const turn=c.startRetainedChatTurn(session,selector,request);assert.equal((await turn.result).ok,true);
      const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic-token');
      let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
      assert.equal(draft.question.classification,'unknown');assert.equal(draft.evidence[0]!.classification,'unknown');
      await assert.rejects(c.prepareRetainedChatGeneration(session,turn.owner,draft),{message:'DISCLOSURE_DENIED'});
      draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic');
      draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'public');
      const preview=await c.prepareRetainedChatGeneration(session,turn.owner,draft);
      const result=await c.confirmRetainedChatGeneration(session,turn.owner,preview);
      assert.equal(result.ok,true);assert.equal(calls,1);assert.equal(authorization,'Bearer synthetic-token');
      assert.deepEqual(received,{question:'synthetic',passages:[{id:0,text:hit.originalExcerpt}]});
      assert.deepEqual(await c.readRetainedChatTurn(session,turn.owner),error('SUPERSEDED'));
      assert.deepEqual(await c.confirmRetainedChatGeneration(session,turn.owner,preview),error('DISCLOSURE_DENIED'));
    } finally {c.dispose();}
  },(req,res)=>{calls++;authorization=String(req.headers.authorization);let body='';req.on('data',chunk=>body+=String(chunk));req.on('end',()=>{
    received=JSON.parse((JSON.parse(body).messages[1] as {content:string}).content);reply(res,generated([{kind:'quotation',text:hit.originalExcerpt,citationIds:[0]}]));
  });});
});

test('06H.2-A2b2c: forged/replayed, restrictive, cross-session and replaced credentials cannot dispatch',async()=>{
  let calls=0;
  await generationFixture(async cfg=>{
    const port={config:()=>cfg,scopeId:()=>root,verify:async()=>{throw Error('no verification without consent');}};
    const c=new SearchController(async()=>{},undefined,undefined,undefined,port),other=new SearchController(async()=>{},undefined,undefined,undefined,port);
    try {
      c.attach(engine(async()=>lease()));other.attach(engine(async()=>lease()));
      const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);assert.equal((await turn.result).ok,true);
      const foreign=other.openRetainedChatSession(),foreignTurn=other.startRetainedChatTurn(foreign,selector,request);assert.equal((await foreignTurn.result).ok,true);
      const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'one');
      const draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
      assert.throws(()=>c.attestRetainedChatClassification(session,turn.owner,structuredClone(draft),draft.question.id,'synthetic'),{message:'DISCLOSURE_DENIED'});
      assert.throws(()=>other.createRetainedChatClassificationDraft(foreign,foreignTurn.owner,stamp),{message:'CANCELLED'});
      const replacement=await c.bindRetainedGenerationCredential(session,turn.owner,'two');
      assert.throws(()=>c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic'),{message:'DISCLOSURE_DENIED'});
      const next=c.createRetainedChatClassificationDraft(session,turn.owner,replacement);
      const allowed=c.attestRetainedChatClassification(session,turn.owner,next,next.question.id,'public');
      assert.throws(()=>c.attestRetainedChatClassification(session,turn.owner,allowed,allowed.question.id,'blocked'),{message:'DISCLOSURE_DENIED'});
      assert.deepEqual(await c.readRetainedChatTurn(session,turn.owner),error('SUPERSEDED'));
      c.clearRetainedGenerationCredential(session,turn.owner);
      await assert.rejects(c.prepareRetainedChatGeneration(session,turn.owner,next),{message:'DISCLOSURE_DENIED'});
      assert.equal(calls,0);
    } finally {c.dispose();other.dispose();}
  },(req,res)=>{calls++;req.resume();reply(res,generated([]));});
});

test('06H.2-A2b2c: source/config drift and reentrant cancellation retire draft and preview before dispatch',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'synthetic',revision:'v1'},
    limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
  try {
    c.attach(engine(async()=>lease()));const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
    assert.equal((await turn.result).ok,true);const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'fixture');
    let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic');
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'public');
    const preview=await c.prepareRetainedChatGeneration(session,turn.owner,draft);
    c.cancelRetainedChatTurn(session,turn.owner);
    assert.deepEqual(await c.confirmRetainedChatGeneration(session,turn.owner,preview),error('DISCLOSURE_DENIED'));
    const next=c.startRetainedChatTurn(session,selector,request);assert.equal((await next.result).ok,true);
    const nextStamp=await c.bindRetainedGenerationCredential(session,next.owner,'fixture');
    const stale=c.createRetainedChatClassificationDraft(session,next.owner,nextStamp);
    cfg.identity.revision='v2';
    assert.throws(()=>c.attestRetainedChatClassification(session,next.owner,stale,stale.question.id,'synthetic'),{message:'CANCELLED'});
    assert.deepEqual(await c.readRetainedChatTurn(session,next.owner),error('SUPERSEDED'));
  } finally {c.dispose();}
});

test('06H.2-A2b2c: empty claims are insufficient evidence and citation/provider failures retire without fallback',async()=>{
  for(const outcome of ['empty','citation','server'] as const){
    let calls=0;
    await generationFixture(async cfg=>{
      const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
      try {
        c.attach(engine(async()=>lease()));const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
        assert.equal((await turn.result).ok,true);const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'fixture');
        let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
        draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic');
        draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'synthetic');
        const result=await c.confirmRetainedChatGeneration(session,turn.owner,await c.prepareRetainedChatGeneration(session,turn.owner,draft));
        assert.deepEqual(result,error(outcome==='empty'?'INSUFFICIENT_EVIDENCE':outcome==='citation'?'INVALID_RESPONSE':'SERVER_ERROR'));
        assert.equal(calls,1);assert.deepEqual(await c.readRetainedChatTurn(session,turn.owner),error('SUPERSEDED'));
      } finally {c.dispose();}
    },(req,res)=>{calls++;req.resume();if(outcome==='server'){res.writeHead(500);res.end();}
      else reply(res,generated(outcome==='empty'?[]:[{kind:'inference',text:'bad citation',citationIds:[9]}]));});
  }
});

test('06H.2-A2b2c: cancelled preview and dispatch verification keep physical admission until drain',async()=>{
  for(const phase of ['preview','dispatch'] as const){
    let calls=0;
    await generationFixture(async cfg=>{
      const held=deferred<void>(),entered=deferred<void>();let block=false;
      const c=new SearchController(async()=>{},undefined,undefined,undefined,{
        config:()=>cfg,scopeId:()=>root,verify:async()=>{if(block){entered.resolve();await held.promise;}}
      });
      try {
        c.attach(engine(async()=>lease()));const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
        assert.equal((await turn.result).ok,true);
        const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'fixture');
        let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
        draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'public');
        draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'synthetic');
        let outcome:Promise<unknown>;
        if(phase==='preview'){
          block=true;
          outcome=assert.rejects(c.prepareRetainedChatGeneration(session,turn.owner,draft),{message:'CANCELLED'});
        }else{
          const preview=await c.prepareRetainedChatGeneration(session,turn.owner,draft);
          block=true;
          outcome=c.confirmRetainedChatGeneration(session,turn.owner,preview).then(result=>assert.deepEqual(result,error('CANCELLED')));
        }
        await entered.promise;
        c.clearRetainedGenerationCredential(session,turn.owner);
        await outcome;
        assert.equal(calls,0);
        assert.deepEqual(await c.startRetainedChatTurn(session,selector,request).result,error('BUSY'));
        held.resolve();await flush();
        assert.equal((await c.startRetainedChatTurn(session,selector,request).result).ok,true);
      }finally{held.resolve();c.dispose();}
    },(req,res)=>{calls++;req.resume();reply(res,generated([]));});
  }
});

test('06H.2-A2b2c: no matching evidence and restrictive change after preview cannot dispatch',async()=>{
  let calls=0;
  await generationFixture(async cfg=>{
    const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
    try{
      let empty=true;
      c.attach(engine(async()=>lease({search:async req=>({...response(req.requestId),hits:empty?[]:[structuredClone(hit)]})})));
      const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
      assert.equal((await turn.result).ok,true);
      const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'fixture');
      assert.throws(()=>c.createRetainedChatClassificationDraft(session,turn.owner,stamp),{message:'INSUFFICIENT_EVIDENCE'});
      assert.equal(calls,0);
      empty=false;
      const next=c.startRetainedChatTurn(session,selector,request);assert.equal((await next.result).ok,true);
      const nextStamp=await c.bindRetainedGenerationCredential(session,next.owner,'fixture');
      let draft=c.createRetainedChatClassificationDraft(session,next.owner,nextStamp);
      draft=c.attestRetainedChatClassification(session,next.owner,draft,draft.question.id,'public');
      draft=c.attestRetainedChatClassification(session,next.owner,draft,draft.evidence[0]!.id,'synthetic');
      const preview=await c.prepareRetainedChatGeneration(session,next.owner,draft);
      assert.equal(preview.config.origin,cfg.origin);assert.equal(preview.scopeId,root);
      assert.equal(preview.inputBytes,Buffer.byteLength(request.query)+Buffer.byteLength(hit.originalExcerpt));
      assert.throws(()=>c.attestRetainedChatClassification(session,next.owner,draft,draft.question.id,'confidential'),{message:'DISCLOSURE_DENIED'});
      assert.deepEqual(await c.confirmRetainedChatGeneration(session,next.owner,preview),error('DISCLOSURE_DENIED'));
      assert.equal(calls,0);
    }finally{c.dispose();}
  },(req,res)=>{calls++;req.resume();reply(res,generated([]));});
});

test('06H.2-A2b2d: completed history is host-owned, selected explicitly, and prior text is generation-only',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'synthetic',revision:'v1'},
    limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
  (c as unknown as {generator:{run:()=>Promise<readonly {kind:'quotation';text:string;citations:readonly EvidenceHit[]}[]>}}).generator={
    run:async()=>[{kind:'quotation',text:hit.originalExcerpt,citations:[hit]}]
  };
  const complete=async(session:object,query:string,prior:unknown=[]):Promise<string>=>{
    const turn=c.startRetainedChatTurn(session,selector,{...request,requestId:query,query},prior);
    const retrieval=await turn.result;assert.equal(retrieval.ok,true);
    const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic');
    let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic');
    for(const item of draft.priorQuestions) draft=c.attestRetainedChatClassification(session,turn.owner,draft,item.id,'public');
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'synthetic');
    const preview=await c.prepareRetainedChatGeneration(session,turn.owner,draft);
    assert.equal(preview.composedQuestion.text===query,draft.priorQuestions.length===0);
    assert.equal((await c.confirmRetainedChatGeneration(session,turn.owner,preview)).ok,true);
    return c.readRetainedChatHistory(session)[0]!.id;
  };
  try {
    c.attach(engine(async()=>lease()));const session=c.openRetainedChatSession(),other=c.openRetainedChatSession();
    const first=await complete(session,'first');
    assert.deepEqual(await c.startRetainedChatTurn(session,selector,request,[first,first]).result,error('DISCLOSURE_DENIED'));
    assert.deepEqual(await c.startRetainedChatTurn(other,selector,request,[first]).result,error('DISCLOSURE_DENIED'));
    const turn=c.startRetainedChatTurn(session,selector,{...request,requestId:'second',query:'second'},[first]);
    assert.equal((await turn.result).ok,true);
    const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic');
    const draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
    assert.equal(draft.priorQuestions.length,1);assert.equal(draft.priorQuestions[0]!.classification,'unknown');
    const view=await c.readRetainedChatTurn(session,turn.owner);assert.equal(view.ok,true);
    if (view.ok) assert.equal(view.value.response.requestId,'second');
    c.clearRetainedGenerationCredential(session,turn.owner);
    assert.deepEqual(c.readRetainedChatHistory(session),[]);
  } finally { c.dispose(); }
});

async function startHistoryDraft(
  c: SearchController,
  session: object,
  query: string,
  prior: string[],
) {
  const turn = c.startRetainedChatTurn(session, selector, { ...request, query }, prior);
  assert.equal((await turn.result).ok, true);
  const stamp = await c.bindRetainedGenerationCredential(session, turn.owner, 'fixture');
  return { turn, draft: c.createRetainedChatClassificationDraft(session, turn.owner, stamp) };
}

test('06H.2-A2b2d: loopback exact explicit history, fresh attestation, no hidden history, complete-turn eviction',async()=>{
  const wire:unknown[]=[], lexical:string[]=[];
  let scope=lease().snapshot;
  await generationFixture(async cfg=>{
    const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async candidate=>assert.deepEqual(candidate,hit)});
    try{
      cfg.limits.maxInputBytes=1024;
      c.attach(engine(async()=>lease({snapshot:scope,search:async req=>{lexical.push(req.query);return response(req.requestId);}})));
      const session=c.openRetainedChatSession();
        const start = async (query: string, prior: string[] = []) => {
          let { turn, draft } = await startHistoryDraft(c, session, query, prior);
          draft = c.attestRetainedChatClassification(
            session,
            turn.owner,
            draft,
            draft.question.id,
            'synthetic',
          );
          draft = c.attestRetainedChatClassification(
            session,
            turn.owner,
            draft,
            draft.evidence[0]!.id,
            'synthetic',
          );
          return { turn, draft };
        };
      const finish=async(query:string,prior:string[]=[])=>{
        let {turn,draft}=await start(query,prior);
        if(prior.length){
          await assert.rejects(c.prepareRetainedChatGeneration(session,turn.owner,draft),{message:'DISCLOSURE_DENIED'});
          for(const item of draft.priorQuestions){
            assert.equal(item.classification,'unknown');
            draft=c.attestRetainedChatClassification(session,turn.owner,draft,item.id,'public');
          }
        }
        const preview=await c.prepareRetainedChatGeneration(session,turn.owner,draft);
        assert.equal(preview.composedQuestion.classification,prior.length?'public':'synthetic');
        assert.equal((await c.confirmRetainedChatGeneration(session,turn.owner,preview)).ok,true);
        return c.readRetainedChatHistory(session).at(-1)!.id;
      };
      const first=await finish('первый');
      // A successful compatible transcript survives unrelated offline Basic Search.
      assert.equal((await c.search(uiRequest('ordinary',1))).ok,true);
      assert.equal(c.readRetainedChatHistory(session)[0]!.id,first);
      await finish('second',[first]);
      assert.deepEqual(wire.slice(0,2),[
        {question:'первый',passages:[{id:0,text:hit.originalExcerpt}]},
        {question:'Prior user question 1:\nпервый\n\nCurrent user question:\nsecond',passages:[{id:0,text:hit.originalExcerpt}]}
      ]);
      assert.deepEqual(lexical.slice(0,2),['первый','second']);
      await finish('third');
      const multibyte=await finish('я'.repeat(256));
      assert.deepEqual(await c.startRetainedChatTurn(session,selector,{...request,query:'я'.repeat(257)}).result,error('INVALID_REQUEST'));
      const oversized=await start('я'.repeat(256),[multibyte]);
      let oversizedDraft=oversized.draft;
      oversizedDraft=c.attestRetainedChatClassification(session,oversized.turn.owner,oversizedDraft,oversizedDraft.priorQuestions[0]!.id,'public');
      const beforeOversized=wire.length;
      await assert.rejects(c.prepareRetainedChatGeneration(session,oversized.turn.owner,oversizedDraft),{message:'LIMIT_EXCEEDED'});
      assert.equal(wire.length,beforeOversized);
      assert.deepEqual(wire[2],{question:'third',passages:[{id:0,text:hit.originalExcerpt}]});
      for(let i=0;i<10;i++)await finish('turn-'+i);
      assert.equal(c.readRetainedChatHistory(session).length,12);
      assert.equal(c.readRetainedChatHistory(session).some(t=>t.id===first),false);
      assert.deepEqual(await c.startRetainedChatTurn(session,selector,request,[first]).result,error('DISCLOSURE_DENIED'));
      assert.deepEqual(await c.startRetainedChatTurn(session,selector,{...request,query:'я'.repeat(257)}).result,error('INVALID_REQUEST'));
      const newest=c.readRetainedChatHistory(session).at(-1)!.id;
      const {turn}=await start('replacement',[newest]);
      await assert.rejects(c.bindRetainedGenerationCredential(session,turn.owner,'replacement'),{message:'CANCELLED'});
      assert.deepEqual(c.readRetainedChatHistory(session),[]);
      assert.equal(wire.length,14);
      await finish('before scope change');
      scope={...scope,coverage:{...scope.coverage,excluded:1}};
      const changed=await start('new scope');
      assert.deepEqual(c.readRetainedChatHistory(session),[]);
      c.cancelRetainedChatTurn(session,changed.turn.owner);
      assert.equal(wire.length,15);
    }finally{c.dispose();}
  },(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer fixture');
    let body='';req.on('data',chunk=>body+=String(chunk));req.on('end',()=>{
      wire.push(JSON.parse(JSON.parse(body).messages[1].content));
      reply(res,generated([{kind:'quotation',text:hit.originalExcerpt,citationIds:[0]}]));
    });
  });
});

test('06H.2-A2b2d: serialized history limits reject atomically and evict only an inactive completed session',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',identity:{model:'synthetic',revision:'v1'},
    limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
  const complete=async(session:object,question:string,expectedError?:string):Promise<void>=>{
    const turn=c.startRetainedChatTurn(session,selector,{...request,requestId:question,query:question});
    assert.equal((await turn.result).ok,true);
    const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic');
    let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic');
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'synthetic');
    const result=await c.confirmRetainedChatGeneration(session,turn.owner,await c.prepareRetainedChatGeneration(session,turn.owner,draft));
    if(expectedError) assert.deepEqual(result,error(expectedError)); else assert.equal(result.ok,true);
  };
  try {
    c.attach(engine(async()=>lease()));
    (c as unknown as {generator:{run:()=>Promise<readonly {kind:'quotation';text:string;citations:readonly EvidenceHit[]}[]>}}).generator={
      run:async()=>[{kind:'quotation',text:'x'.repeat(70*1024),citations:[hit]}]
    };
    const rejected=c.openRetainedChatSession();
    await complete(rejected,'too-large','LIMIT_EXCEEDED');
    assert.deepEqual(c.readRetainedChatHistory(rejected),[]);
    c.closeRetainedChatSession(rejected);

    (c as unknown as {generator:{run:()=>Promise<readonly {kind:'quotation';text:string;citations:readonly EvidenceHit[]}[]>}}).generator={
      run:async()=>[{kind:'quotation',text:'x'.repeat(60*1024),citations:[hit]}]
    };
    const sessions=[c.openRetainedChatSession(),c.openRetainedChatSession(),c.openRetainedChatSession(),c.openRetainedChatSession()];
    for(const [index,session] of sessions.entries()) await complete(session,`bounded-${index}`);
    const priorLarge=c.readRetainedChatHistory(sessions[3]!)[0]!.id;
    await complete(sessions[3]!,'byte-eviction');
    assert.equal(c.readRetainedChatHistory(sessions[3]!).length,1);
    assert.notEqual(c.readRetainedChatHistory(sessions[3]!)[0]!.id,priorLarge);
    const sizes:number[]=[];
    for(const session of sessions){
      const verified=await c.readVerifiedRetainedChatHistory(session);assert.equal(verified.ok,true);
      if(verified.ok)sizes.push(Buffer.byteLength(JSON.stringify({history:verified.value,lastUsed:Date.now()}),'utf8'));
    }
    assert.ok(sizes.every(size=>size<=64*1024));
    assert.ok(sizes.reduce((sum,size)=>sum+size,0)<=256*1024);
    const active=c.startRetainedChatTurn(sessions[3]!,selector,{...request,requestId:'active',query:'active'});
    assert.equal((await active.result).ok,true);
    const fifth=c.openRetainedChatSession();
    assert.throws(()=>c.readRetainedChatHistory(sessions[0]!),{message:'CANCELLED'});
    assert.equal((await c.readRetainedChatTurn(sessions[3]!,active.owner)).ok,true);
    c.closeRetainedChatSession(fifth);
  } finally { c.dispose(); }
});

test('06H.2-A2b2d: history revocation denies stale consent and fences reentrant completion publication', async () => {
  for (const reason of [
    'source',
    'runtime',
    'provider',
    'classification',
    'publication',
  ] as const) {
    let calls = 0;
    await generationFixture(
      async (cfg) => {
        let current = cfg,
          signal: AbortSignal | undefined,
          retired = 0;
        const c = new SearchController(async () => {}, undefined, undefined, undefined, {
          config: () => current,
          scopeId: () => root,
          verify: async () => {},
        });
        try {
          c.attach(
            engine(async (_selector, captured) => {
              signal = captured;
              return lease();
            }),
          );
          const session = c.openRetainedChatSession();
          const start = async (query: string, prior: string[] = []) => {
            let { turn, draft } = await startHistoryDraft(c, session, query, prior);
            for (const item of [draft.question, ...draft.priorQuestions, ...draft.evidence]) {
              draft = c.attestRetainedChatClassification(
                session,
                turn.owner,
                draft,
                item.id,
                'synthetic',
              );
            }
            return {
              turn,
              draft,
              preview: await c.prepareRetainedChatGeneration(session, turn.owner, draft),
            };
          };
          const first = await start('first');
          assert.equal(
            (await c.confirmRetainedChatGeneration(session, first.turn.owner, first.preview)).ok,
            true,
          );
          const id = c.readRetainedChatHistory(session)[0]!.id;
          const next = await start('next', [id]);
          assert.equal(calls, 1);
          if (reason === 'source') {
            let observed: number | undefined;
            c.invalidateSource([
              () => {
                observed = c.readRetainedChatHistory(session).length;
              },
            ]);
            assert.equal(observed, 0);
          } else if (reason === 'runtime') {
            c.beginRuntimeSettingsChange(undefined, false);
            c.endRuntimeSettingsChange();
          } else if (reason === 'provider') {
            current = { ...cfg, identity: { ...cfg.identity, revision: 'changed' } };
          } else if (reason === 'publication') {
            assert.ok(signal);
            signal.addEventListener(
              'abort',
              () => {
                retired++;
                c.invalidateSource([]);
              },
              { once: true },
            );
          } else {
            assert.throws(
              () =>
                c.attestRetainedChatClassification(
                  session,
                  next.turn.owner,
                  next.draft,
                  next.draft.priorQuestions[0]!.id,
                  'confidential',
                ),
              { message: 'DISCLOSURE_DENIED' },
            );
          }
          assert.equal(
            (await c.confirmRetainedChatGeneration(session, next.turn.owner, next.preview)).ok,
            false,
          );
          assert.deepEqual(c.readRetainedChatHistory(session), []);
          assert.deepEqual(
            await c.startRetainedChatTurn(session, selector, request, [id]).result,
            error('DISCLOSURE_DENIED'),
          );
          assert.equal(calls, reason === 'publication' ? 2 : 1, reason);
          assert.equal(retired, reason === 'publication' ? 1 : 0);
          assert.deepEqual(
            await c.confirmRetainedChatGeneration(session, next.turn.owner, next.preview),
            error('DISCLOSURE_DENIED'),
          );
          assert.equal(calls, reason === 'publication' ? 2 : 1, reason);
        } finally {
          c.dispose();
        }
      },
      (req, res) => {
        calls++;
        req.resume();
        reply(res, generated([{ kind: 'quotation', text: hit.originalExcerpt, citationIds: [0] }]));
      },
    );
  }
});

test('POLICY.3d2 history read cancellation settles logically and preserves one physical scope slot',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  const c=new SearchController(async()=>{},undefined,undefined,undefined,{config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
  const held=deferred<void>(),entered=deferred<void>();let hold=false;
  try{
    c.attach(engine(async()=>lease({verify:async()=>{if(hold){entered.resolve();await held.promise;}}})));
    (c as unknown as {generator:{run:()=>Promise<readonly {kind:'quotation';text:string;citations:readonly EvidenceHit[]}[]>}}).generator={
      run:async()=>[{kind:'quotation',text:hit.originalExcerpt,citations:[hit]}]};
    const session=c.openRetainedChatSession(),turn=c.startRetainedChatTurn(session,selector,request);
    assert.equal((await turn.result).ok,true);
    const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic');
    let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.question.id,'synthetic');
    draft=c.attestRetainedChatClassification(session,turn.owner,draft,draft.evidence[0]!.id,'synthetic');
    assert.equal((await c.confirmRetainedChatGeneration(session,turn.owner,await c.prepareRetainedChatGeneration(session,turn.owner,draft))).ok,true);
    hold=true;
    const read=c.readVerifiedRetainedChatHistory(session);await entered.promise;
    assert.deepEqual(await c.readVerifiedRetainedChatHistory(session),error('BUSY'));
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    c.invalidateSource([]);
    assert.deepEqual(await read,error('SUPERSEDED'));
    assert.deepEqual(c.readRetainedChatHistory(session),[]);
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    hold=false;held.resolve();await flush();
    assert.equal((await c.startScopedChatRetrieval(selector,request).result).ok,true);
    assert.deepEqual(await c.readVerifiedRetainedChatHistory(session),{apiVersion:1,ok:true,value:[]});
  }finally{held.resolve();c.dispose();}
});

test('POLICY.3d3 retained citations resolve by host-owned identity and guard native open and selection',async()=>{
  const cfg:ProviderConfig={state:'configured',transport:'local',origin:'http://127.0.0.1:1',
    identity:{model:'synthetic',revision:'v1'},limits:{timeoutMs:1000,maxInputBytes:4096,maxCandidates:3,maxOutputTokens:32,maxConcurrent:1}};
  let stale=false,opens=0,selections=0,holdOpen=false,driftOnOpen=false;
  const held=deferred<void>(),entered=deferred<void>();
  const {SourceNavigator}=await import('../plugin/src/search/navigation');
  const file={path:hit.sourceId};
  const navigator=new SourceNavigator({read:async()=>Buffer.from('synthetic evidence\n')},{
    exact:path=>path===file.path?file:null,
    open:async(_file,guard)=>{
      guard();opens++;
      if(driftOnOpen)stale=true;
      if(holdOpen){entered.resolve();await held.promise;}
      guard();
      return {text:()=> 'synthetic evidence\n',select:(_from,_to,check)=>{check();selections++;}};
    }
  });
  const c=new SearchController((citation,authority)=>navigator.open(citation,authority),undefined,undefined,undefined,
    {config:()=>cfg,scopeId:()=>root,verify:async()=>{}});
  try{
    c.attach(engine(async()=>lease({verify:async()=>{if(stale)throw Error('STALE');}})));
    (c as unknown as {generator:{run:()=>Promise<readonly {kind:'quotation';text:string;citations:readonly EvidenceHit[]}[]>}}).generator={
      run:async()=>[{kind:'quotation',text:hit.originalExcerpt,citations:[hit]}]};
    const session=c.openRetainedChatSession(),other=c.openRetainedChatSession();
    const complete=async()=>{
      const turn=c.startRetainedChatTurn(session,selector,request);
      assert.equal((await turn.result).ok,true);
      const stamp=await c.bindRetainedGenerationCredential(session,turn.owner,'synthetic');
      let draft=c.createRetainedChatClassificationDraft(session,turn.owner,stamp);
      for(const item of [draft.question,...draft.evidence])draft=c.attestRetainedChatClassification(session,turn.owner,draft,item.id,'synthetic');
      assert.equal((await c.confirmRetainedChatGeneration(session,turn.owner,await c.prepareRetainedChatGeneration(session,turn.owner,draft))).ok,true);
      return c.readRetainedChatHistory(session).at(-1)!.id;
    };
    const id=await complete();
    for(const result of [c.openRetainedChatCitation(other,id,0,0),c.openRetainedChatCitation(session,'foreign',0,0),
      c.openRetainedChatCitation(session,id,-1,0),c.openRetainedChatCitation(session,id,0,1),
      c.openRetainedChatCitation(session,id,0,0.5)]) assert.deepEqual(await result,error('NAVIGATION_REJECTED'));
    assert.equal(opens,0);
    assert.deepEqual(await c.openRetainedChatCitation(session,id,0,0),{apiVersion:1,ok:true,value:null});
    assert.equal(opens,1);assert.equal(selections,1);
    stale=true;
    assert.deepEqual(await c.openRetainedChatCitation(session,id,0,0),error('SOURCE_STALE'));
    assert.equal(opens,1);assert.deepEqual(c.readRetainedChatHistory(session),[]);
    stale=false;const drift=await complete();driftOnOpen=true;
    assert.deepEqual(await c.openRetainedChatCitation(session,drift,0,0),error('SOURCE_STALE'));
    assert.equal(opens,2);assert.equal(selections,1);assert.deepEqual(c.readRetainedChatHistory(session),[]);
    stale=false;driftOnOpen=false;const next=await complete();
    holdOpen=true;
    const navigation=c.openRetainedChatCitation(session,next,0,0);await entered.promise;
    assert.deepEqual(await c.readVerifiedRetainedChatHistory(session),error('BUSY'));
    c.closeRetainedChatSession(session);
    assert.deepEqual(await navigation,error('CANCELLED'));
    assert.deepEqual(await c.startScopedChatRetrieval(selector,request).result,error('BUSY'));
    held.resolve();await flush();
    assert.equal(opens,3);assert.equal(selections,1);
    assert.equal((await c.startScopedChatRetrieval(selector,request).result).ok,true);
  }finally{held.resolve();c.dispose();navigator.dispose();}
});

/** B-06: actual public noncredential reranking admission can coexist with
 * scoped retrieval. Hold source verification, not a real provider request. */
for(const mode of ['success','throw-before','throw-after','terminal'] as const)
test('completion protocol drains deferred reranking cancellation: '+mode,async t=>{
  let sends=0;
  await generationFixture(async cfg=>{
    const verified=deferred<void>(),verifyRelease=deferred<void>(),scopeRelease=deferred<void>();
    let c:SearchController,armed=false,attempts=0,nativeCalls=0;
    const events:string[]=[];
    c=new SearchController(async()=>{},undefined,undefined,{
      config:()=>cfg,scopeId:()=>root,verify:async()=>{verified.resolve();await verifyRelease.promise;}
    },undefined,()=>{if(armed)events.push('hook');});
    const internal=c as unknown as {rerankProfiles:import('../plugin/src/ai/rerank-profile').RerankRuntimeProfiles;
      activeEvidence:{reranking?:{abort:AbortController}}};
    let active:Promise<void>|undefined;
    const off=c.subscribeEvidence(()=>{if(armed)events.push('evidence');});
    const offLife=c.subscribe(()=>{if(armed)events.push('observer');});
    t.mock.method(console,'warn',()=>{});
    try{
      c.attach(engine(async(_input,signal)=>{
        signal.addEventListener('abort',()=>{events.push('scoped-enter');c.cancelRerank();events.push('scoped-return');},{once:true});
        await scopeRelease.promise;return lease();
      }));
      internal.rerankProfiles.installSyntheticFixture(cfg,root,'retirement-completion');
      assert.equal((await c.search(uiRequest('synthetic',1))).ok,true);
      active=c.rerankConfirmed(c.prepareRerank(),'synthetic','fixture');
      await verified.promise;
      const owner=internal.activeEvidence.reranking!.abort,real=owner.abort.bind(owner);
      owner.signal.addEventListener('abort',()=>nativeCalls++,{once:true});
      let fail=mode==='throw-before'||mode==='throw-after';
      owner.abort=()=>{
        attempts++;events.push('role-enter');
        if(fail&&mode==='throw-before'){events.push('role-return');throw Error('synthetic failure');}
        real();
        if(mode==='terminal'){c.dispose();c.dispose();}
        events.push('role-return');
        if(fail&&mode==='throw-after')throw Error('synthetic failure');
      };
      const turn=c.startScopedChatRetrieval(selector,request);
      armed=true;turn.cancel();assert.deepEqual(await turn.result,error('CANCELLED'));
      assert.equal(attempts,1);
      const expected=['scoped-enter','scoped-return','role-enter','role-return'];
      expected.push(...(mode==='terminal'?['hook','observer']:['evidence']));
      assert.deepEqual(events,expected);
      assert.equal(nativeCalls,mode==='throw-before'?0:1);
      assert.equal(sends,0);
      if(mode==='terminal'){assert.equal(c.captureSourceAuthority(),null);c.dispose();assert.deepEqual(events,expected);}
      else{
        assert.equal(c.sharedAuthorityTransition(),false);
        if(fail){
          assert.equal(c.evidenceOperationStatus('reranking').phase,'failed');
          assert.equal((await c.search(uiRequest('independent',1))).ok,true);
          assert.equal(attempts,1,'ordinary Basic does not retry failed role pin');
          fail=false;c.cancelRerank();assert.equal(attempts,2);assert.equal(nativeCalls,1);
        }else{c.cancelRerank();assert.equal(attempts,1);}
      }
      verifyRelease.resolve();scopeRelease.resolve();await active;await flush();
      assert.equal(sends,0);
      assert.equal(nativeCalls,1);
    }finally{armed=false;off();offLife();verifyRelease.resolve();scopeRelease.resolve();c.dispose();await active?.catch(()=>{});}
  },(_req,res)=>{sends++;reply(res,{});});
});

// O1/O2/O4/O5: admitted roles, not an injected generation owner. Hold
// original verification before provider dispatch and inspect the exact pin.
for(const role of ['reranking','generation'] as const)
for(const route of ['direct','shared'] as const)
for(const afterSignal of [false,true])
for(const disposition of ['retry-success','retry-failure','running-failure','initial-failure'] as const)
test('P0.2 admitted terminal owner '+role+'/'+route+'/'+afterSignal+'/'+disposition,async t=>{
  let sends=0;
  await generationFixture(async cfg=>{
    const verified=deferred<void>(),release=deferred<void>();
    let armed=false,attempts=0,nativeCalls=0;
    const events:string[]=[],diagnostics:string[]=[];
    const port={config:()=>cfg,scopeId:()=>root,verify:async()=>{verified.resolve();await release.promise;}};
    const c=new SearchController(async()=>{},undefined,undefined,port,port,()=>{if(armed)events.push('hook');});
    type Pin={owner?:AbortController;attempted:boolean;running?:boolean;failed?:boolean};
    const i=c as unknown as {rerankProfiles:import('../plugin/src/ai/rerank-profile').RerankRuntimeProfiles;
      activeEvidence:Partial<Record<typeof role,{abort:AbortController}>>;retirement:{obligations:Pin[]};concreteOwners():Set<AbortController>};
    const off=c.subscribe(()=>{if(armed){events.push('observer');c.dispose();}});
    let active:Promise<void>|undefined;
    t.mock.method(console,'warn',(message:unknown)=>{diagnostics.push(String(message));});
    try{
      c.attach(engine(async()=>lease()));i.rerankProfiles.installSyntheticFixture(cfg,root,'terminal-owner-fixture');
      assert.equal((await c.search(uiRequest('synthetic',1))).ok,true);
      active=role==='generation'?c.generationConfirmed(c.prepareGeneration('fixture'),'synthetic'):
        c.rerankConfirmed(c.prepareRerank(),'synthetic','fixture');
      await verified.promise;
      const owner=i.activeEvidence[role]!.abort,real=owner.abort.bind(owner);
      owner.signal.addEventListener('abort',()=>nativeCalls++,{once:true});
      const cancel=()=>role==='generation'?c.cancelGeneration():c.cancelRerank();
      owner.abort=()=>{
        attempts++;events.push('abort');
        if(attempts===1){
          if(afterSignal)real();
          if(disposition==='running-failure')c.dispose();
          else if(disposition!=='initial-failure')c.sealTerminal();
          cancel(); // sealed callback cannot execute another cancellation
          throw Error('synthetic failure');
        }
        assert.equal(disposition==='retry-success'||disposition==='retry-failure',true);
        if(disposition==='retry-success'){real();return;}
        throw Error('synthetic terminal failure');
      };
      armed=true;
      if(disposition==='initial-failure')c.dispose();
      else if(route==='direct')cancel();
      else c.invalidate();
      const pin=i.retirement.obligations.find(p=>p.owner===owner);
      assert.ok(pin?.failed);assert.equal(pin.running,false);
      assert.equal(i.concreteOwners().has(owner),true);
      assert.equal(c.captureSourceAuthority(),null);
      assert.equal((await c.search(uiRequest('denied',1))).ok,false);
      const retry=disposition==='retry-success'||disposition==='retry-failure';
      if(retry){
        assert.deepEqual(events,['abort']);
        assert.equal(diagnostics.filter(x=>x==='SEARCH_TERMINAL_RETIREMENT_FAILED').length,0);
        // Original reviewer control: detached failed pin survives late settlement.
        release.resolve();await active;await flush();
        assert.ok(i.retirement.obligations.includes(pin));
        c.dispose();
      }
      c.dispose();c.dispose();
      assert.equal(attempts,retry?2:1);
      assert.deepEqual(events,retry?['abort','abort','hook','observer']:['abort','hook','observer']);
      assert.equal(nativeCalls,afterSignal||disposition==='retry-success'?1:0);
      assert.equal(i.retirement.obligations.includes(pin),disposition!=='retry-success');
      assert.equal(diagnostics.filter(x=>x==='SEARCH_TERMINAL_RETIREMENT_FAILED').length,disposition==='retry-success'?0:1);
      release.resolve();await active;await flush();c.dispose();
      assert.equal(sends,0);assert.equal(attempts,retry?2:1);
      assert.equal(i.retirement.obligations.includes(pin),disposition!=='retry-success');
      assert.equal(i.concreteOwners().has(owner),disposition!=='retry-success');
      assert.equal(diagnostics.filter(x=>x==='SEARCH_TERMINAL_RETIREMENT_FAILED').length,disposition==='retry-success'?0:1);
    }finally{armed=false;off();release.resolve();c.dispose();await active?.catch(()=>{});}
  },(_req,res)=>{sends++;reply(res,{});});
});
