const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createProxy}=require('../src/proxy.cjs');

const failure=(code,message=code)=>Object.assign(Error(message),{code});
const flush=()=>new Promise(resolve=>setImmediate(resolve));

// The fake core owns all calls including crash recovery. No binary is launched
// and only the temporary test profile is read or written.
function fixture(t,takeover='system'){
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'roytools-reconnect-'));
 const home=path.join(userData,'proxy');
 fs.mkdirSync(home);
 fs.writeFileSync(path.join(home,'preferences.json'),JSON.stringify({
   takeover,mode:'default',profileId:'local',profiles:[{id:'local',name:'测试',body:'rules: ["MATCH,DIRECT"]',selections:{Exit:'B'}}]
 }));
 const exists=fs.existsSync;
 t.mock.method(fs,'existsSync',file=>String(file).endsWith(path.join('RoyToolsTunnel','RoyTools-Core.exe'))||exists(file));
 const f={home,modern:true,switches:[],onSwitch:takeover=>({takeover}),instances:[],starts:[],stops:0,checks:[],recoveries:[],onStart:()=>({}),onStatus:()=>({})};
 class Core {
   constructor(dir,onExit){assert.equal(dir,home);this.onExit=onExit;f.instances.push(this);}
   async call(op,args){
     switch(op){
       case 'start':case 'start-tun':f.starts.push(args);return f.onStart();
       case 'status':f.checks.push(args);return f.onStatus();
       case 'set-routing':return f.onRouting(args.profile);
       case 'switch-takeover':f.switches.push(args.takeover);return f.onSwitch(args.takeover);
       case 'stop':f.stops++;return true;
       default:throw Error('未预期的操作'+op);
     }
   }
   crash(){this.dead=true;this.onExit();}
   async dispose(){if(!this.dead)this.crash();}
 }
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 f.tick=async ms=>{t.mock.timers.tick(ms);await flush();};
 f.proxy=createProxy({userData,Core,prepareGeo:async()=>{},runCore:async(_file,args)=>{if(args[0]==='capabilities')return {stdout:f.modern?'switch-takeover-v1\nset-routing-v1':''};f.recoveries.push(args[0]);}});
 t.after(async()=>{try{await f.proxy.stop();}finally{fs.rmSync(userData,{recursive:true,force:true});}});
 return f;
}

test('多次轮询超时、WinINet读取失败与断网等待都保留本地代理和音乐入口',async t=>{
 const f=fixture(t),{proxy}=f;
 const musicProxy={host:'127.0.0.1',port:12345};
 f.onStart=()=>({musicProxy});
 await proxy.invoke('start');
 for(const code of ['TIMEOUT','TIMEOUT','TIMEOUT','PROBE_FAILED','PROBE_FAILED','PROBE_FAILED']){
   f.onStatus=()=>{throw failure(code);};
   await f.tick(1000);
   assert.equal(proxy.state().activeTakeover,'system');
   assert.equal(proxy.musicProxy(),musicProxy);
 }
 f.onStatus=()=>({waitingForNetwork:true,musicProxy});
 await f.tick(1000);
 assert.equal(proxy.state().connected,true);
 assert.equal(proxy.state().waitingForNetwork,true);
 f.onStatus=()=>({waitingForNetwork:false,musicProxy,up:42});
 await proxy.resume();
 assert.equal(f.checks.length,8);
 assert.equal(f.checks.at(-1).resume,true);
 assert.equal(proxy.state().waitingForNetwork,false);
 assert.equal(proxy.state().up,42);
 assert.equal(f.stops,0);
 assert.equal(f.starts.length,1);
});

test('系统代理短时变化后恢复，确认外部接管后不抢回',async t=>{
 const f=fixture(t),{proxy}=f;
 await proxy.invoke('start');
 const changed=()=>{throw failure('PROXY_CHANGED','Windows系统代理已被更改');};
 f.onStatus=changed;
 await f.tick(1000);await f.tick(1000);
 f.onStatus=()=>({});
 await f.tick(1000);
 f.onStatus=changed;
 await f.tick(1000);await f.tick(1000);
 assert.equal(proxy.state().connected,true);
 await f.tick(1000);
 await proxy.resume();await f.tick(60000);
 assert.equal(proxy.state().status,'error');
 assert.equal(f.stops,1);
 assert.equal(f.starts.length,1);
});

test('TUN桥连续失效后按原选择重建，无网络时退避，唤醒立即重试',async t=>{
 const f=fixture(t,'tun'),{proxy}=f;
 await proxy.invoke('start');
 f.onStatus=()=>{throw failure('TUNNEL_LOST');};
 await f.tick(1000);await f.tick(1000);
 assert.equal(f.stops,0);
 await f.tick(1000);
 assert.equal(proxy.state().reconnecting,true);
 assert.equal(f.stops,1);
 f.onStart=()=>{throw failure('NO_UPLINK');};
 await f.tick(1000);await f.tick(1000);
 assert.equal(f.starts.length,2);
 f.onStart=()=>({});
 await proxy.resume();
 assert.equal(proxy.state().activeTakeover,'tun');
 assert.equal(proxy.state().connected,true);
 assert.equal(f.starts.length,3);
 assert.deepEqual(f.starts[0],f.starts[2]);
 assert.equal(f.starts[2].profile.groupSelections.Exit,'B');
});

test('核心意外退出只重连一次，旧回调无效，重试遇到配置错误就终止',async t=>{
 const f=fixture(t,'tun'),{proxy}=f;
 await proxy.invoke('start');
 f.instances[0].crash();
 await flush();
 assert.equal(proxy.state().reconnecting,true);
 assert.deepEqual(f.recoveries,['recover-tun']);
 await Promise.all([proxy.resume(),proxy.resume()]);
 f.instances[0].onExit();
 await flush();
 assert.equal(f.starts.length,2);
 assert.equal(proxy.state().connected,true);
 await f.tick(1000); // A successful status resets crash backoff.
 f.onStart=()=>{throw Error('核心无法载入当前配置或分流规则');};
 f.instances[1].crash();
 await flush();await f.tick(1000);
 assert.equal(proxy.state().status,'error');
 await proxy.resume();await f.tick(60000);
 assert.equal(f.starts.length,3);
});

test('主动停止或退出取消重连，重复唤醒无效',async t=>{
 const f=fixture(t),{proxy}=f;
 await Promise.all([proxy.invoke('start'),proxy.stop()]);
 assert.equal(f.starts.length,0);
 for(const close of [()=>proxy.invoke('stop'),()=>proxy.stop()]){
   await proxy.invoke('start');
   f.instances.at(-1).crash();
   await flush();
   assert.equal(proxy.state().reconnecting,true);
   const count=f.starts.length;
   const queued=proxy.resume();
   await close();await queued;
   await proxy.resume();await f.tick(60000);
   assert.equal(f.starts.length,count);
   assert.equal(proxy.state().status,'off');
 }
});

test('登录时TUN尚无网络，用户取消后恢复网络也不会自行启动',async t=>{
 const f=fixture(t,'tun'),{proxy}=f;
 f.onStart=()=>{throw failure('NO_UPLINK');};
 await proxy.invoke('start');
 assert.equal(proxy.state().reconnecting,true);
 await proxy.invoke('stop');
 await proxy.resume();await f.tick(60000);
 assert.equal(f.starts.length,1);
 assert.equal(proxy.state().status,'off');
});

test('旧TUN核心在离线唤醒时保持接管，新网络上线且原网卡持续失效才重建',async t=>{
 const f=fixture(t,'tun'),{proxy}=f;
 await proxy.invoke('start');
 f.onStatus=()=>{throw Error('原网络连接已断开，请重新连接代理');};
 await proxy.resume();await f.tick(1000);await f.tick(1000);await f.tick(1000);
 assert.equal(proxy.state().waitingForNetwork,true);
 assert.equal(f.stops,0);
 await proxy.resume(true);await f.tick(1000);await f.tick(1000);
 assert.equal(f.stops,1);
 assert.equal(proxy.state().reconnecting,true);
 await f.tick(1000);
 assert.equal(f.starts.length,2);
});

test('启动配置错误不会进入断线重连流程',async t=>{
 const f=fixture(t),{proxy}=f;
 f.onStart=()=>{throw Error('配置缺少节点、代理组或规则');};
 await assert.rejects(proxy.invoke('start'),/配置缺少/);
 await proxy.resume();await f.tick(60000);
 assert.equal(proxy.state().status,'error');
 assert.equal(f.starts.length,1);
});

test('旧轮询回执不能影响重新打开的代理，唤醒时不会并发轮询',async t=>{
 const f=fixture(t),{proxy}=f;
 await proxy.invoke('start');
 const pending=Promise.withResolvers();
 f.onStatus=()=>pending.promise;
 const poll=proxy.resume();
 await proxy.resume();await f.tick(1000);
 assert.equal(f.checks.length,1);
 await proxy.invoke('stop');await proxy.invoke('start');
 pending.resolve({up:999,waitingForNetwork:true});
 await poll;
 assert.equal(proxy.state().waitingForNetwork,false);
 assert.equal(proxy.state().up,0);
 assert.equal(proxy.state().connected,true);
});

test('系统代理与TUN双向在线切换，不重启监听，不修改分流、出口和曲库入口',async t=>{
 const f=fixture(t),{proxy}=f;
 const musicProxy={host:'127.0.0.1',port:12345};
 f.onStart=()=>({musicProxy});
 await proxy.invoke('setMode',{mode:'music'});
 await proxy.invoke('start');
 let release;
 f.onSwitch=takeover=>new Promise(resolve=>{release=()=>resolve({takeover,musicProxy});});
 const changes=proxy.invoke('setTakeover',{takeover:'tun'});
 await flush();
 assert.equal(proxy.state().switching,true);
 assert.equal(proxy.state().connected,true);
 assert.equal(proxy.state().activeTakeover,'system');
 assert.equal(proxy.musicProxy(),musicProxy);
 await f.tick(5000);assert.equal(f.checks.length,0);
 release();await changes;
 assert.equal(proxy.state().switching,false);
 assert.equal(proxy.state().activeTakeover,'tun');
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.home,'preferences.json'))).takeover,'tun');
 await proxy.invoke('setTakeover',{takeover:'tun'});
 f.onSwitch=takeover=>({takeover,musicProxy});
 await proxy.invoke('setTakeover',{takeover:'system'});
 assert.equal(proxy.state().activeTakeover,'system');
 assert.equal(proxy.state().mode,'music');
 assert.equal(proxy.state().selections.Exit,'B');
 assert.equal(proxy.musicProxy(),musicProxy);
 assert.deepEqual(f.switches,['tun','system']);
 assert.equal(f.starts.length,1);assert.equal(f.stops,0);assert.equal(f.instances.length,1);
});

test('在线切换六档分流与失败回滚始终保持开关和节点',async t=>{
 const f=fixture(t,'tun'),{proxy}=f;
 await proxy.invoke('start');
 const seen=[];
 f.onRouting=p=>{
   assert.equal(proxy.state().connected,true);
   assert.equal(proxy.state().routing,true);
   assert.equal(p.groupSelections.Exit,'B');
   seen.push(p.mode);
   return {mode:p.mode,takeover:'tun'};
 };
 const modes=['rule','music','ai','global','direct','default'];
 for(const mode of modes){
   await proxy.invoke('setMode',{mode});
   assert.equal(proxy.state().mode,mode);
   assert.equal(proxy.state().status,'connected');
 }
 assert.deepEqual(seen,modes);
 f.onRouting=()=>{throw Error('模拟拒绝');};
 await assert.rejects(proxy.invoke('setMode',{mode:'music'}),/模拟拒绝/);
 assert.equal(proxy.state().mode,'default');
 assert.equal(proxy.state().routing,false);
 assert.equal(proxy.state().activeTakeover,'tun');
 assert.equal(proxy.state().connected,true);
 assert.equal(f.starts.length,1);assert.equal(f.stops,0);
});

test('目标接管失败或旧服务无法切换时保留现有连接',async t=>{
 const f=fixture(t),{proxy}=f;
 f.modern=false;
 await proxy.invoke('start');
 await assert.rejects(proxy.invoke('setTakeover',{takeover:'tun'}),/授权或修复/);
 assert.equal(f.switches.length,0);
 assert.equal(proxy.state().connected,true);
 assert.equal(f.stops,0);
 await proxy.invoke('stop');
 f.modern=true;
 await proxy.invoke('start');
 f.onSwitch=()=>{throw failure('NO_UPLINK');};
 await assert.rejects(proxy.invoke('setTakeover',{takeover:'tun'}),/NO_UPLINK/);
 assert.equal(proxy.state().takeover,'system');
 assert.equal(proxy.state().activeTakeover,'system');
 assert.equal(proxy.state().connected,true);
 assert.equal(proxy.state().switching,false);
 assert.equal(f.stops,1);
});

test('晚到的轮询不覆盖切换结果，回执超时按核心真实状态确认',async t=>{
 const f=fixture(t),{proxy}=f;
 await proxy.invoke('start');
 let release;
 f.onStatus=()=>new Promise(resolve=>{release=()=>resolve({takeover:'system'});});
 await f.tick(1000);
 f.onSwitch=()=>{throw failure('TIMEOUT');};
 f.onStatus=()=>({takeover:'tun'});
 await proxy.invoke('setTakeover',{takeover:'tun'});
 release();await flush();
 assert.equal(proxy.state().takeover,'tun');
 assert.equal(proxy.state().activeTakeover,'tun');
 assert.equal(f.stops,0);
});
