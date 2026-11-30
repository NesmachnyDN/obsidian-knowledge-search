(async phase => {
  // Executed exclusively in the disposable, no-route host of obsidian-host-smoke.sh.
  const assert=(condition,label)=>{if(!condition)throw Error('HS_NATIVE_'+label);};
  const get=()=>app.plugins.plugins['oks-synthetic-evidence'];
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const ready=async previous=>{
    for(let i=0;i<100;i++){
      const p=get(),engine=p?.standalone;
      if(engine&&engine!==previous){
        await engine.whenIdle();
        if(p.standalone===engine&&engine.status().status==='ready')return p;
      }
      await delay(50);
    }
    throw Error('HS_NATIVE_READY_'+(get()?.standaloneError??'unavailable'));
  };
  const names=['ScopeFile.md','ScopeHidden/one.md','ScopeHidden/nested/two.md','ScopeHidden-other/allowed.md','Pattern.scopeprivate.md','ScopeSibling.md'];
  const rules=['ScopeFile.md','ScopeHidden/','/\\.scopeprivate\\.md$/'];
  const forbidden=new Set([names[0],names[1],names[2],names[4]]);
  const allowed=names.filter(name=>!forbidden.has(name)).sort();
  const raw='---\nscore: 17\n---\n# Scope synthetic\nHSNATIVE common marker.\n';
  const query=async (p,properties=false)=>{
    const request={protocolVersion:2,requestId:'hs-native',query:properties?'':'HSNATIVE common marker.',
      requestedMode:'lexical',limit:20,matchMode:'literal',
      ...(properties?{predicates:[{key:'score',valueType:'number',operator:'eq',value:17}]}:{})};
    const r=await p.api.request({apiVersion:1,operation:'search',request});
    assert(r.ok&&r.value.status==='ok','SEARCH_'+(r.error??r.value?.error??''));
    return r.value.hits.map(hit=>hit.sourceId).sort();
  };
  const expect=async (p,expected)=>{
    assert(JSON.stringify(await query(p))===JSON.stringify(expected),'LITERAL');
    assert(JSON.stringify(await query(p,true))===JSON.stringify(expected),'PROPERTIES');
  };
  const nativeParity=()=>{
    for(const name of names)assert(app.metadataCache.isUserIgnored(name)===forbidden.has(name),'MATCH_'+name);
  };
  const checkReader=async p=>{
    const reader=p.sourceReader;
    assert(reader?.hardSearchScope?.current(),'LIVE_LEASE');
    for(const name of names){
      assert(reader.hardSearchScope.allows(name)===!forbidden.has(name),'LEASE_MATCH');
      if(forbidden.has(name)){
        let denied=false;
        try{await reader.read(name);}catch(e){denied=e?.message==='SEARCH_SCOPE_RESTRICTED';}
        assert(denied,'READ_DENIAL');
      }
    }
  };
  const set=async value=>{assert(typeof app.vault.setConfig==='function','NATIVE_SETTING');await app.vault.setConfig('userIgnoreFilters',value);};
  if(phase==='change'){
    let p=await ready();
    assert(app.vault.getConfig('userIgnoreFilters')===null,'DEFAULT');
    for(const folder of ['ScopeHidden','ScopeHidden/nested','ScopeHidden-other'])await app.vault.createFolder(folder);
    for(const name of names)await app.vault.create(name,raw);
    p=await ready();await expect(p,[...names].sort());
    let previous=p.standalone;const defaultLease=p.nativeExclusions;
    await set([]);p=await ready(previous);
    assert(Array.isArray(app.vault.getConfig('userIgnoreFilters'))&&app.vault.getConfig('userIgnoreFilters').length===0,'EMPTY');
    assert(!defaultLease.scope.current(),'DEFAULT_RETIRED');
    await expect(p,[...names].sort());
    previous=p.standalone;const old=p.nativeExclusions;
    // Observe the actual descriptor boundary across the source handoff. No
    // instrumentation is installed in production; this is a synthetic fixture.
    const proto=Object.getPrototypeOf(p.sourceReader),read=proto.readDescriptor,reads=[];
    assert(typeof read==='function','DESCRIPTOR_PORT');
    proto.readDescriptor=function(path){reads.push(path);return read.call(this,path);};
    try{
      await set(rules);p=await ready(previous);
      assert(!old.scope.current(),'OLD_RETIRED');nativeParity();
      await expect(p,allowed);await checkReader(p);
      assert(reads.length>0&&reads.every(path=>!forbidden.has(path)),'NO_EXCLUDED_DESCRIPTOR_READ');
      const r=await p.searchController.open(0);
      assert(r.ok,'NAVIGATION');
      assert(allowed.includes(app.workspace.getMostRecentLeaf()?.view?.file?.path),'NAVIGATION_PATH');
      globalThis.__oksNativeScopeOldParser=p.standalone.parser;
    }finally{proto.readDescriptor=read;}
    return 'OBSIDIAN_NATIVE_SCOPE_CHANGE_PASS: default empty file folder descendant pattern sibling literal Properties descriptor denial navigation';
  }
  if(phase==='reload'){
    let p=await ready();
    assert(globalThis.__oksNativeScopeOldParser?.stopped===true,'OLD_WORKER_STOPPED');
    nativeParity();await expect(p,allowed);await checkReader(p);
    const previous=p.standalone,old=p.nativeExclusions;
    await set([]);p=await ready(previous);
    assert(!old.scope.current(),'RELOAD_LEASE_RETIRED');await expect(p,[...names].sort());
    return 'OBSIDIAN_NATIVE_SCOPE_RELOAD_PASS: restored restricted generation old worker stopped newly eligible recovery';
  }
  throw Error('HS_NATIVE_UNKNOWN_PHASE');
})
