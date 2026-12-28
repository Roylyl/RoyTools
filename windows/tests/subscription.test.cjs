'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {parseSources,loadSource}=require('../src/subscription.cjs');
const {fetchLimited}=require('../src/proxy-rules.cjs');
const {createProxy}=require('../src/proxy.cjs');
const {ProxyCore,executable}=require('../src/proxy-rpc.cjs');

const url='https://example.invalid/sub?q=a+b%2Bc&clash=3&extend=1';
const b64=(s,type='base64')=>Buffer.from(s).toString(type);
const inline='trojan://demo@example.invalid:443?sni=example.invalid#Sample';
const config='proxies: [{name: Demo, type: socks5, server: 127.0.0.1, port: 1080}]\nproxy-groups: [{name: Exit, type: select, proxies: [Demo]}]\nrules: ["MATCH,Exit"]';
const corePath=process.env.ROYTOOLS_TEST_CORE||executable;

test('包装链接只解一层参数编码，签名中的+、%2B和&均保留',()=>{
  const escaped=encodeURIComponent(url);
  for(const raw of [
    url,escaped,b64(url),b64(url,'base64url'),'# comment\n'+url,'<'+url+'>',url.replace('https:','ssconf:'),'shadowrocket://add/'+url,'v2raytun://import/'+escaped,url.replaceAll('&','&amp;'),
    'clash://install-config?url='+escaped+'&name=Demo',
    'clashmeta://install-config?url='+url+'&name=Demo',
    'stash://install-config?url='+escaped,'sing-box://import-remote-profile?url='+escaped,
    'hiddify://import/'+url+'#Demo','surge:///install-config?url='+escaped,
    'sub://'+b64(url,'base64url')+'#Demo','shadowrocket://add/'+b64('sub://'+b64(url))
  ])assert.equal(parseSources(raw)[0].url,url);
  assert.equal(parseSources('clash://install-config?name=%E7%A4%BA%E4%BE%8B&url='+escaped)[0].name,'示例');
  assert.equal(parseSources(url+'\n'+url).length,1);
  assert.equal(parseSources('http://user:pw@127.0.0.1:80#A')[0].url,undefined);
  assert.equal(parseSources(url+'#剩余50%')[0].name,'剩余50%');
  assert.throws(()=>parseSources('clash://install-config?url=file:///ignored'),/无效/);
  assert.throws(()=>parseSources(url+'\n'+inline),/分开/);
});

test('重定向逐跳检查，规则更新依然仅HTTPS，拒绝超限、回环和网页',async()=>{
  let count=0;
  const redirect=target=>async()=>{count++;return new Response(null,{status:302,headers:{location:target}});};
  await assert.rejects(fetchLimited('http://example.invalid',256,redirect(url)),/HTTPS/);
  await assert.rejects(loadSource({url},redirect('http://example.invalid/other')),/HTTPS/);
  assert.equal(count,1);
  await assert.rejects(loadSource({url},redirect(url)),/循环/);
  await assert.rejects(loadSource({url},async()=>new Response('<html>Login</html>')),/网页/);
  await assert.rejects(fetchLimited(url,4,async()=>new Response('12345')),/超过/);
  await assert.rejects(loadSource({url},async()=>new Response(null,{status:403})),/403/);
});

function setup(t){
  const userData=fs.mkdtempSync(path.join(os.tmpdir(),'roy-sub-'));
  const responses=new Map(),logs=[];
  let calls=0;
  class OfflineCore extends ProxyCore {
    constructor(home){super(home,null,corePath);}
    call(op,data){
      assert.equal(op,'normalize-subscription');
      return super.call(op,data);
    }
  }
  const proxy=createProxy({userData,Core:OfflineCore,log:(_,line)=>logs.push(line),
    runCore:async()=>{throw Error('禁止触碰系统代理');},
    subscriptionFetch:async(address,options)=>{
      calls++;
      assert.equal(options.credentials,'omit');
      assert.match(options.headers['User-Agent'],/Clash.Meta/);
      assert.ok(responses.has(address),'只允许访问模拟响应');
      return responses.get(address)();
    }});
  const saved=()=>JSON.parse(fs.readFileSync(path.join(userData,'proxy','preferences.json'),'utf8')).profiles;
  t.after(async()=>{await proxy.stop();fs.rmSync(userData,{recursive:true,force:true});});
  return {proxy,responses,saved,logs,count:()=>calls};
}

test('真实核心识别完整配置、独立节点、链接列表、Base64、SIP008和sing-box',async t=>{
  const f=setup(t);
  const list=inline+'\r\n'+inline.replace('trojan://demo','trojan://pass');
  const json=JSON.stringify({outbounds:[{type:'socks',tag:'A',server:'127.0.0.1',server_port:1000}]});
  const sip=JSON.stringify({servers:[{remarks:'Demo',server:'127.0.0.1',server_port:1080,password:'demo',method:'aes-128-gcm'}]});
  for(const [body,nodes] of [[config,1],[inline,1],[list,2],[b64(list),2],[b64(config,'base64url'),1],
    [json,1],[b64(json),1],[sip,1],['proxies: [{name: Test, type: socks5, server: 127.0.0.1, port: 1000}]',1]]){
    const state=await f.proxy.invoke('importUrl',{url:body});
    assert.equal(state.importInfo.nodeCount,nodes);
    assert.equal(state.profiles.at(-1).type,'inline');
    const out=f.saved().at(-1).body;
    if(body===config)assert.equal(out,config);
    else {assert.match(out,/MATCH,/);assert.match(out,/proxy-groups:/);}
    assert.doesNotMatch(JSON.stringify(state),/trojan:\/\/|example\.invalid:443|password/);
  }
  assert.equal(f.count(),0);
});

test('短链更新保留原始地址和已选配置，失败不覆盖，批量更新可部分成功',async t=>{
  const f=setup(t);
  const second='https://example.invalid/other';
  const landing='https://example.invalid/file';
  f.responses.set(url,()=>new Response(null,{status:302,headers:{location:'/file'}}));
  f.responses.set(landing,()=>new Response(Buffer.from('\ufeff'+config,'utf16le')));
  f.responses.set(second,()=>new Response(inline));
  const state=await f.proxy.invoke('importUrl',{url:'clash://install-config?url='+encodeURIComponent(url)+'&name=Demo\n'+second});
  assert.equal(state.importInfo.profileCount,2);
  assert.equal(f.saved()[0].url,url);
  assert.equal(f.saved()[0].body,config);
  assert.equal(state.profiles[0].name,'Demo');
  const id=state.profileId;
  f.responses.set(landing,()=>new Response('<html>PRIVATE-KEY</html>'));
  await assert.rejects(f.proxy.invoke('updateProfiles',{id}),/网页/);
  f.responses.set(second,()=>new Response(config));
  const updated=await f.proxy.invoke('updateProfiles');
  assert.equal(updated.importInfo.failed,1);
  assert.equal(updated.importInfo.profileCount,1);
  assert.equal(f.saved()[1].body,config);
  assert.equal(f.saved()[0].body,config);
  assert.equal(updated.profileId,id);
  assert.doesNotMatch(JSON.stringify([updated,f.logs]),/PRIVATE-KEY|example\.invalid\/|trojan:|extend=|q=a/);
  await f.proxy.invoke('editProfile',{id,url:inline});
  assert.equal(f.saved()[0].type,'inline');
  assert.equal(f.saved()[0].url,undefined);
  await f.proxy.invoke('editProfile',{id,url:second});
  assert.equal(f.saved()[0].url,second);
});

test('无效内容不落盘，不会把响应正文里的链接拿去二次下载',async t=>{
  const f=setup(t);
  for(const body of ['','没有节点','{"error":"expired"}','https://example.invalid/secret2','proxies: []']){
    f.responses.set(url,()=>new Response(body));
    await assert.rejects(f.proxy.invoke('importUrl',{url}));
    assert.deepEqual(f.proxy.state().profiles,[]);
  }
  assert.equal(f.count(),5);
  assert.doesNotMatch(JSON.stringify(f.logs),/example\.invalid|secret2/);
});
