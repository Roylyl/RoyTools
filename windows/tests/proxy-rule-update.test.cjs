const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {createProxy}=require('../src/proxy.cjs');
const {rulesStore}=require('../src/proxy-rules.cjs');
const {ProxyCore,executable}=require('../src/proxy-rpc.cjs');
class FixtureCore extends ProxyCore {
 constructor(home,onExit){super(home,onExit,process.env.ROYTOOLS_TEST_CORE||executable);}
}
const offlineHarness={Core:FixtureCore,runCore:async()=>({stdout:''}),prepareGeo:async()=>{}};

function release(version,rule='MATCH,DIRECT'){
 const fallback='MATCH,DIRECT', ai={rules:['DOMAIN,ai-'+version+'.example.test,GLOBAL',fallback],providers:{}};
 const body=JSON.stringify({version,ai,rule:{rules:rule===fallback?[fallback]:[rule,fallback],providers:{}}});
 const manifest={version,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),music:{domainSuffixes:['music-'+version+'.example.test']}};
 return {body,manifest};
}
test('损坏或缺失的仓库包不会阻塞默认、全局、直连',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-bad-pack-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 for(const file of ['routing-version.json','routing-rules.json','routing-cache.json'])fs.writeFileSync(path.join(dir,file),'bad-json');
 const store=rulesStore(dir,undefined,dir);
 for(const mode of ['default','global','direct'])assert.deepEqual(store.policy(mode),{});
 assert.throws(()=>store.policy('ai'),/规则清单不可用/);
});

test('内置清单有效而规则文件损坏时，手动检查并修复同版，旧版不降级',async t=>{
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-repair-'));
 const home=path.join(userData,'proxy'),bundled=path.resolve(__dirname,'../..');
 const good=release('97.0.1');let published=release('97.0.0'),probes=0,downloads=0,offline=false;
 const originalRead=fs.readFileSync;
 t.mock.method(fs,'readFileSync',function(file,...args){
   if(file===path.join(bundled,'routing-version.json'))return Buffer.from(JSON.stringify(good.manifest));
   if(file===path.join(bundled,'routing-rules.json')){probes++;return Buffer.from('incomplete');}
   return originalRead.call(this,file,...args);
 });
 const proxy=createProxy({...offlineHarness,userData,fetchImpl:async url=>{
   if(offline)throw Error('模拟离线');
   if(new URL(url).pathname.endsWith('routing-version.json'))return new Response(JSON.stringify(published.manifest));
   downloads++;return new Response(published.body);
 }});
 t.after(async()=>{try{await proxy.stop();}finally{fs.rmSync(userData,{recursive:true,force:true});}});
 await assert.rejects(proxy.invoke('checkRules'),/旧版本/);
 await assert.rejects(proxy.invoke('updateRules'),/旧版本/);
 assert.equal(downloads,0);
 published=good;
 for(let i=0;i<2;i++){
   const check=await proxy.invoke('checkRules');
   assert.equal(check.available,true);assert.equal(check.repair,true);assert.equal(check.version,'97.0.1');
 }
 assert.equal(probes,1);
 offline=true;await assert.rejects(proxy.invoke('updateRules'),/离线/);offline=false;
 await proxy.invoke('updateRules');assert.equal(downloads,1);
 assert.equal((await proxy.invoke('checkRules')).available,false);
 const restored=rulesStore(home);
 assert.deepEqual(restored.policy('ai').rules,JSON.parse(good.body).ai.rules);
 assert.equal(probes,1);
});

test('规则更新在临时核心验收，通过后启用，失败时保留缓存并恢复原出口',async t=>{
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-update-'));
 const home=path.join(userData,'proxy'), cache=path.join(home,'routing-cache.json');
 let published=release('96.0.0'),offline=false,failStarts=new Set();
 const starts=[], probes=[], stops=[], sessions=new Set();
 const original=ProxyCore.prototype.call;
 t.mock.method(ProxyCore.prototype,'call',function(op,data,timeout){
   if(op==='stop')stops.push(this);
   if(op==='start'||op==='set-routing'){
     const p=data.profile;
     if(data.takeover==='fixture')probes.push(p.mode);
     else{
       sessions.add(this);starts.push({mode:p.mode,version:p.rulesVersion,rules:p.rules,domains:p.musicDomains});
       if(failStarts.has(p.rulesVersion))return Promise.reject(Error('模拟分流拒绝'));
     }
     // All core launches are real, restricted to loopback and isolated from host networking.
     return original.call(this,op,{...data,takeover:'fixture'},timeout);
   }
   return original.call(this,op,data,timeout);
 });
 const proxy=createProxy({...offlineHarness,userData,fetchImpl:async url=>{
   if(offline)throw Error('模拟离线');
   return new Response(new URL(url).pathname.endsWith('routing-version.json')?JSON.stringify(published.manifest):published.body);
 }});
 t.after(async()=>{try{await proxy.stop();}finally{fs.rmSync(userData,{recursive:true,force:true});}});
 const fixture=path.join(userData,'local.yaml');
 fs.writeFileSync(fixture,'proxies:\n  - {name: A, type: http, server: 127.0.0.1, port: 12345}\n  - {name: B, type: http, server: 127.0.0.1, port: 12346}\nproxy-groups:\n  - {name: Exit, type: select, proxies: [A,B]}\nrules: ["MATCH,DIRECT"]');
 await proxy.invoke('importFile',{path:fixture});
 await proxy.invoke('setMode',{mode:'ai'});
 await proxy.invoke('updateRules');
 assert.deepEqual(probes,['rule','ai','music']);
 await proxy.invoke('start');
 await proxy.invoke('setNode',{group:'Exit',node:'B'});
 await proxy.invoke('setExit',{group:'Exit'});
 const originalCache=fs.readFileSync(cache,'utf8');
 const count=starts.length, stopCount=stops.length;
 await proxy.invoke('updateRules');
 offline=true;await assert.rejects(proxy.invoke('updateRules'),/离线/);offline=false;
 published=release('96.0.1','IP-CIDR,invalid-address,DIRECT');
 await assert.rejects(proxy.invoke('updateRules'));
 assert.equal(starts.length,count);assert.equal(stops.length,stopCount);
 assert.equal(proxy.state().connected,true);assert.equal(fs.readFileSync(cache,'utf8'),originalCache);
 published=release('96.0.2');failStarts.add('96.0.2');
 await assert.rejects(proxy.invoke('updateRules'),/模拟分流拒绝/);
 assert.deepEqual(starts.at(-1).version,'96.0.2');
 const restored=proxy.state();
 assert.equal(restored.ruleVersion,'96.0.0');assert.equal(restored.connected,true);
 assert.equal(restored.mode,'ai');assert.equal(restored.selectedGroup,'Exit');
 assert.equal(restored.groups.find(g=>g.name==='Exit').current,'B');
 assert.equal(fs.readFileSync(cache,'utf8'),originalCache);
 failStarts.clear();
 await proxy.invoke('updateRules');
 assert.equal(proxy.state().ruleVersion,'96.0.2');
 assert.equal(rulesStore(home).version(),'96.0.2');
 assert.equal(proxy.state().groups.find(g=>g.name==='Exit').current,'B');
 assert.match(starts.at(-1).rules[0],/ai-96\.0\.2/);
 // Even a storage failure after the new runtime is up must restore the last working core.
 published=release('96.0.3');
 const rename=fs.renameSync;
 const diskFail=t.mock.method(fs,'renameSync',function(from,to){
   if(to===cache)throw Error('模拟缓存不可写');
   return rename(from,to);
 });
 await assert.rejects(proxy.invoke('updateRules'),/模拟缓存不可写/);
 diskFail.mock.restore();
 assert.deepEqual(starts.slice(-2).map(x=>x.version),['96.0.3','96.0.2']);
 assert.equal(proxy.state().ruleVersion,'96.0.2');assert.equal(rulesStore(home).version(),'96.0.2');
 assert.equal(proxy.state().groups.find(g=>g.name==='Exit').current,'B');
 for(const [i,mode] of ['rule','music','default','global','direct'].entries()){
   await proxy.invoke('setMode',{mode});
   const count=starts.length, beforeStops=stops.length;
   const version='96.0.'+(i+4), match='DOMAIN,rule-'+version+'.example.test,DIRECT';
   published=release(version,match);
   await proxy.invoke('updateRules');
   assert.equal(proxy.state().connected,true);assert.equal(rulesStore(home).version(),version);
   const applies=mode==='rule'||mode==='music';
   assert.equal(starts.length,count+Number(applies));assert.equal(stops.length,beforeStops);
   if(mode==='rule')assert.equal(starts.at(-1).rules[0],match);
   if(mode==='music')assert.deepEqual(starts.at(-1).domains,published.manifest.music.domainSuffixes);
 }
 await proxy.invoke('setMode',{mode:'ai'});
 const updated=fs.readFileSync(cache,'utf8');
 published=release('96.0.9');failStarts=new Set(['96.0.8','96.0.9']);
 await assert.rejects(proxy.invoke('updateRules'),/模拟分流拒绝/);
 assert.equal(fs.readFileSync(cache,'utf8'),updated);
 assert.equal(proxy.state().connected,true);assert.equal(proxy.state().status,'connected');
 assert.equal(stops.length,0);assert.equal(sessions.size,1);
});
