const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {once}=require('node:events');
const {ProxyCore:BaseCore,executable:bundled}=require('../src/proxy-rpc.cjs');
const executable=process.env.ROYTOOLS_TEST_CORE||bundled;
class ProxyCore extends BaseCore {
 constructor(home,onExit){super(home,onExit,executable);}
 call(...args){return super.call(...args);}
}
const isolated={Core:ProxyCore,runCore:async()=>({stdout:''})};
const {rulesStore}=require('../src/proxy-rules.cjs');
const {createProxy}=require('../src/proxy.cjs');
const fixture=path.join(__dirname,'../fixtures/direct.yaml');
const direct=fs.readFileSync(fixture,'utf8');

test('断开时导入与模式记忆、内置规则与导入校验',async t=>{
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-profile-'));
 t.after(()=>fs.rmSync(userData,{recursive:true,force:true}));
 const p=createProxy({...isolated,userData});assert.equal(p.state().connected,false);
 const imported=await p.invoke('importFile',{path:fixture});assert.equal(imported.profiles.length,1);
 assert.equal(imported.profiles[0].name,'direct');
 const replacement=path.join(userData,'replacement.yaml');
 fs.writeFileSync(replacement,'mode: direct\nrules:\n  - MATCH,DIRECT\n');await p.invoke('editProfile',{id:imported.profileId,path:replacement,name:'新文件'});
 assert.equal(JSON.parse(fs.readFileSync(path.join(userData,'proxy','preferences.json'))).profiles[0].body,fs.readFileSync(replacement,'utf8'));
 await p.invoke('setMode',{mode:'ai'});await p.invoke('setTakeover',{takeover:'tun'});
 await p.invoke('setLan',{enabled:true,port:7878});
 const restored=createProxy({...isolated,userData});assert.equal(restored.state().mode,'ai');assert.equal(restored.state().takeover,'tun');
 assert.equal(restored.state().lan.port,7878);assert.equal(restored.state().connected,false);
 await p.invoke('removeProfile',{id:imported.profileId});assert.equal(p.state().profileId,'');
});

test('隔离核心通过纯直连配置传输HTTP并在核心中记录活动请求',async t=>{
 assert.ok(fs.existsSync(executable),'先构建Windows代理核心');
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-core-'));
 const core=new ProxyCore(home);
 const server=http.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{server.closeAllConnections();server.close();await core.dispose();fs.rmSync(home,{recursive:true,force:true});});
 const status=await core.call('start',{takeover:'fixture',profile:{mode:'default',subscriptionYAML:direct}});
 const reached=once(server,'request');
 const marker=new URL('http://127.0.0.1:'+server.address().port+'/roytools-proof');
 const request=http.get({host:'127.0.0.1',port:status.port,path:marker.href,headers:{host:marker.host}});
 const response=once(request,'response');
 const [incoming,outgoing]=await reached;
 assert.equal(incoming.url,marker.pathname);
 const snapshot=await core.call('connections');assert.ok(snapshot.connections.some(c=>String(c.metadata.destinationPort)===marker.port&&c.chains.includes('DIRECT')));
 outgoing.end('received');const [res]=await response;const chunks=[];for await(const chunk of res)chunks.push(chunk);
 assert.equal(Buffer.concat(chunks).toString(),'received');await core.call('stop');
 await assert.rejects(core.call('start',{takeover:'fixture',profile:{mode:'default',subscriptionYAML:direct,lanPort:server.address().port}}),/端口已占用/);
});
test('六档在用户进程内合成并运行，保留代理组及选择，仅音乐档创建专用入口',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-modes-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const rules=rulesStore(home);
 const profile='proxies:\n  - {name: A, type: http, server: 127.0.0.1, port: 12345}\n  - {name: B, type: http, server: 127.0.0.1, port: 12346}\nproxy-groups:\n  - {name: Exit, type: select, proxies: [A,B]}\nrules:\n  - MATCH,Exit\n';
 for(const mode of ['default','rule','music','ai','global','direct']){
  const core=new ProxyCore(home);
  try {
   const result=await core.call('start',{takeover:'fixture',profile:{mode,subscriptionYAML:profile,groupSelections:{Exit:'B'},...rules.policy(mode)}});
   assert.equal(result.groups[0].current,'B',mode);assert.equal(!!result.musicProxy,mode==='music',mode);
   await core.call('stop');
  }finally{ await core.dispose();}
 }
});

test('默认模式仅提供订阅GLOBAL的可选出口，单组测速限于该组成员',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-provider-'));
 const core=new ProxyCore(home);
 t.after(async()=>{await core.dispose();fs.rmSync(home,{recursive:true,force:true});});
 const subscriptionYAML='proxies:\n  - {name: A, type: http, server: 127.0.0.1, port: 12345}\n  - {name: B, type: http, server: 127.0.0.1, port: 12346}\nproxy-groups:\n  - {name: Exit, type: select, proxies: [A]}\n  - {name: GLOBAL, type: select, proxies: [DIRECT, Exit]}\nrules:\n  - MATCH,Exit\n';
 const state=await core.call('start',{takeover:'fixture',profile:{mode:'default',subscriptionYAML}});
 assert.deepEqual(state.globalChoices,['Exit']);
 await core.call('select',{group:'GLOBAL',node:'Exit'});
 await assert.rejects(core.call('select',{group:'GLOBAL',node:'B'}),/节点不在此组内/);
 await assert.rejects(core.call('latency',{group:'Exit',node:'B'}),/节点不可用/);
});

test('在应用中选择及恢复服务商出口后，其他分流模式记住独立的备用出口',async t=>{
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-exits-'));
 const call=ProxyCore.prototype.call;let starts=0;
 // Exercise the normal UI actions against Mihomo without changing Windows networking.
 t.mock.method(ProxyCore.prototype,'call',function(op,data,timeout){
   if(op==='start')starts++;
   return call.call(this,op,op==='start'?{...data,takeover:'fixture'}:data,timeout);
 });
 const proxy=createProxy({...isolated,userData});
 t.after(async()=>{await proxy.stop();fs.rmSync(userData,{recursive:true,force:true});});
 const file=path.join(userData,'provider.yaml');
 fs.writeFileSync(file,'proxies:\n  - {name: A, type: http, server: 127.0.0.1, port: 12345}\n  - {name: B, type: http, server: 127.0.0.1, port: 12346}\nproxy-groups:\n  - {name: Exit, type: select, proxies: [A,B]}\n  - {name: GLOBAL, type: select, proxies: [DIRECT, Exit]}\nrules:\n  - MATCH,Exit\n');
 await proxy.invoke('importFile',{path:file});
 await proxy.invoke('start');
 assert.equal((await proxy.invoke('setExit',{group:'Exit'})).selectedGroup,'Exit');
 await proxy.invoke('setNode',{group:'Exit',node:'B'});
 await proxy.invoke('setMode',{mode:'ai'});
 assert.equal((await proxy.invoke('setExit',{group:'A'})).selectedGroup,'A');
 assert.equal((await proxy.invoke('setMode',{mode:'default'})).selectedGroup,'Exit');
 const restored=await proxy.invoke('restoreDefaults');
 assert.deepEqual(restored.selections,{});
 assert.equal(starts,1);assert.equal(restored.connected,true);
 assert.equal(restored.groups.find(g=>g.name==='Exit').current,'A');
 await proxy.invoke('setMode',{mode:'direct'});
 await assert.rejects(proxy.invoke('setExit',{group:'B'}),/直连模式/);
 assert.equal((await proxy.invoke('setMode',{mode:'ai'})).selectedGroup,'A');
});
