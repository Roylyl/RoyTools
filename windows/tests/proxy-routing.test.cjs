const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {ProxyCore,executable}=require('../src/proxy-rpc.cjs');
const {seedGeoData}=require('../src/proxy-geodata.cjs');
class LocalCore extends ProxyCore {
 constructor(home,exit){super(home,exit,process.env.ROYTOOLS_TEST_CORE||executable);}
}
const {rulesStore}=require('../src/proxy-rules.cjs');
const {createProxy}=require('../src/proxy.cjs');
const {createHash}=require('node:crypto');

async function endpoint(label,proxy=false){
 const server=http.createServer((_req,res)=>res.end(label));
 if(proxy)server.on('connect',(_request,client)=>{
  client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  client.once('data',()=>client.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: '+label.length+'\r\n\r\n'+label));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');return server;
}
async function request(proxy,host,dest){
 const headers={host:host+':'+dest};
 if(proxy.username)headers['Proxy-Authorization']='Basic '+Buffer.from(proxy.username+':'+proxy.password).toString('base64');
 const res=await new Promise((resolve,reject)=>{
   const req=http.get({host:'127.0.0.1',port:proxy.port,path:'http://'+headers.host+'/route',headers,agent:false},resolve);
   req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('测试请求超时')));
 });
 const chunks=[];for await(const chunk of res)chunks.push(chunk);return Buffer.concat(chunks).toString();
}
test('纯本地双出口区分分流、服务商选择、音乐专属入站、恢复默认',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-route-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const targets=await Promise.all([endpoint('DIRECT'),endpoint('A',true),endpoint('B',true)]);
 t.after(()=>{for(const s of targets){s.closeAllConnections();s.close();}});
 const [dest,portA,portB]=targets.map(s=>s.address().port);
 const cases={
  default:[['music.example.test','B'],['other.example.test','DIRECT']],
  rule:[['chatgpt.com','B'],['mi.com','DIRECT']],
  music:[['raw.githubusercontent.com','DIRECT'],['roylyl.github.io','DIRECT'],['raw.githubusercontent.com','B',true],['roylyl.github.io','B',true],['other.github.io','DIRECT',true],['raw.githubusercontent.com.example.test','DIRECT',true]],
  ai:[['chatgpt.com','B'],['api.openai.com','B'],['api.anthropic.com','B'],['claude.ai','B'],['google.com','DIRECT'],['music.example.test','DIRECT']],
  global:[['other.example.test','B']],
  direct:[['music.example.test','DIRECT']]
 };
 const hosts=[...new Set(Object.values(cases).flat().map(([host])=>host))];
 const profile='proxies:\n  - {name: A, type: http, server: 127.0.0.1, port: '+portA+'}\n  - {name: B, type: http, server: 127.0.0.1, port: '+portB+'}\nproxy-groups:\n  - {name: Exit, type: select, proxies: [A,B]}\nrules:\n  - DOMAIN-SUFFIX,music.example.test,Exit\n  - DOMAIN,mi.com,Exit\n  - MATCH,DIRECT\nhosts:\n'+hosts.map(h=>'  '+h+': 127.0.0.1').join('\n')+'\n';
 const rules=rulesStore(home);
 await seedGeoData(home);
 const core=new LocalCore(home);
 try{
   let port;
   for(const [mode,requests] of [...Object.entries(cases),['default',cases.default]]){
     const p=await core.call(port?'set-routing':'start',{takeover:'fixture',profile:{subscriptionYAML:profile,mode,selectedGroup:'Exit',groupSelections:{Exit:'B'},...rules.policy(mode)}});
     port??=p.port;
     assert.equal(p.port,port);
     for(const [host,expected,musicInbound] of requests)
       assert.equal(await request(musicInbound?p.musicProxy:p,host,dest),expected,mode+' '+host+' music='+!!musicInbound);
   }
   await core.call('select',{group:'Exit',node:'A'});
   assert.equal(await request({port},'music.example.test',dest),'A');
   await core.call('stop');
 }finally{await core.dispose();}
});

test('运行中更新仓库规则改变实际请求出口，保留订阅选择且仅重载相关档位',async t=>{
 const [direct,a,b]=await Promise.all([endpoint('DIRECT'),endpoint('A',true),endpoint('B',true)]);
 t.after(()=>{for(const server of [direct,a,b]){server.closeAllConnections();server.close();}});
 const baseline=require('../../routing-version.json');
 const version=baseline.version.replace(/\d+$/,n=>String(Number(n)+1));
 const body=JSON.stringify({version,rule:{rules:['DOMAIN,chatgpt.com,DIRECT','MATCH,PROXY'],providers:{}},
   ai:{rules:['DOMAIN,new.example.test,PROXY','MATCH,DIRECT'],providers:{}}});
 const manifest={version,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),
   music:{domainSuffixes:['new.example.test']}};
 let listener,starts=0;
 const call=ProxyCore.prototype.call;
 t.mock.method(ProxyCore.prototype,'call',async function(op,data,timeout){
   if(op!=='start'||data?.takeover!=='system')return call.call(this,op,data,timeout);
   starts++;
   listener=await call.call(this,op,{...data,takeover:'fixture'},timeout);
   return listener;
 });
 const profile='proxies:\n  - {name: A, type: http, server: 127.0.0.1, port: '+a.address().port+'}\n  - {name: B, type: http, server: 127.0.0.1, port: '+b.address().port+'}\nproxy-groups:\n  - {name: Exit, type: select, proxies: [A,B]}\nrules:\n  - DOMAIN,provider.test,Exit\n  - MATCH,DIRECT\nhosts:\n  chatgpt.com: 127.0.0.1\n  new.example.test: 127.0.0.1\n  provider.test: 127.0.0.1\n';
 const cases=[
   ['rule','chatgpt.com','B','DIRECT'],['ai','new.example.test','DIRECT','B'],['music','new.example.test','DIRECT','B'],
   ['default','provider.test','B','B'],['global','new.example.test','B','B'],['direct','provider.test','DIRECT','DIRECT']
 ];
 for(const [mode,host,before,after] of cases){
   const home=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-reload-'));
   const proxy=createProxy({userData:home,Core:LocalCore,runCore:async()=>({stdout:''}),fetchImpl:async url=>new Response(new URL(url).pathname.endsWith('routing-version.json')?JSON.stringify(manifest):body)});
   try {
     const file=path.join(home,'profile.yaml');fs.writeFileSync(file,profile);
     await proxy.invoke('importFile',{path:file});
     await proxy.invoke('setMode',{mode});
     await proxy.invoke('start');
     await proxy.invoke('setNode',{group:'Exit',node:'B'});
     if(['rule','music','ai','global'].includes(mode))await proxy.invoke('setExit',{group:'Exit'});
     const receive=()=>request(mode==='music'?listener.musicProxy:listener,host,direct.address().port);
     assert.equal(await receive(),before,mode+' 更新前');
     assert.equal((await proxy.invoke('checkRules')).available,true);
     const previousStarts=starts;
     const updated=await proxy.invoke('updateRules');
     assert.equal(updated.ruleVersion,version);
     assert.equal(updated.groups.find(g=>g.name==='Exit').current,'B');
     assert.equal(await receive(),after,mode+' 更新后');
     assert.equal(starts,previousStarts,mode+' 更新时保持连接');
     if(mode==='music')assert.equal(await request(listener,host,direct.address().port),'DIRECT');
     assert.equal((await proxy.invoke('checkRules')).available,false);
   }finally{await proxy.stop();fs.rmSync(home,{recursive:true,force:true});}
 }
});
