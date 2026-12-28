const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash,randomUUID} = require('node:crypto');
const {execFile,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {ProxyCore,executable} = require('./proxy-rpc.cjs');
const {rulesStore,atomic} = require('./proxy-rules.cjs');
const {seedGeoData} = require('./proxy-geodata.cjs');
const exec = promisify(execFile);
const modes=['default','rule','music','ai','global','direct'];
const {parseSources,loadSource,bodyText,limit:profileLimit}=require('./subscription.cjs');
const winSystem=path.join(process.env.SystemRoot || 'C:\\Windows','System32');
const ps=path.join(winSystem,'WindowsPowerShell','v1.0','powershell.exe');
async function readService(){
 try{
   const {stdout}=await exec(executable,['service-state'],{windowsHide:true,timeout:5000});
   return {ready:'已就绪',installed:'已安装 · 已停止',absent:'未安装'}[stdout.trim()]||'无法读取';
 }catch{return '无法读取';}
}
async function installService(){
 if(!fs.existsSync(executable))throw Error('未找到RoyTools代理核心');
 const quote=s=>"'"+s.replaceAll("'","''")+"'";
 const {stdout}=await exec(path.join(winSystem,'whoami.exe'),['/user','/fo','csv','/nh'],{windowsHide:true});
 const sid=stdout.match(/\bS-1-\d+(?:-\d+)+\b/i)?.[0];if(!sid)throw Error('无法识别当前Windows用户');
 // Snapshot the installer and pin the exact executable before asking for UAC.
 // The elevated process never evaluates scripts from the user-writable checkout.
 const script=await fs.promises.readFile(path.resolve(__dirname,'../proxy/install.ps1'),'utf8');
 const hash=createHash('sha256');for await(const bytes of fs.createReadStream(executable))hash.update(bytes);
 const install='$ErrorActionPreference="Stop";$env:PSModulePath=Join-Path $PSHOME "Modules";Set-Location ([Environment]::SystemDirectory);try { & {\n'+
   script+'\n} -OwnerSid '+quote(sid)+' -Source '+quote(executable)+' -ExpectedDigest '+quote(hash.digest('hex'))+'; exit 0 } catch {exit 1}';
 const bootstrap='$ErrorActionPreference="Stop"; $payload=[Console]::In.ReadToEnd();$p=Start-Process -FilePath '+
   quote(ps)+' -ArgumentList @("-NoProfile","-NonInteractive","-EncodedCommand",$payload) -Verb RunAs -WindowStyle Hidden -PassThru -Wait;exit $p.ExitCode';
 try{await new Promise((resolve,reject)=>{
   const proc=spawn(ps,['-NoProfile','-NonInteractive','-Command',bootstrap],{windowsHide:true,stdio:['pipe','ignore','ignore']});
   proc.once('error',reject);proc.once('close',code=>code===0?resolve():reject(Error('安装失败')));
   proc.stdin.on('error',reject);proc.stdin.end(Buffer.from(install,'utf16le').toString('base64'));
 });}
 catch{throw Error('服务安装未完成，请确认Windows授权窗口后重试');}
}
function createProxy({userData,log=()=>{},onChange=()=>{},fetchImpl=fetch,subscriptionFetch=fetchImpl,Core=ProxyCore,prepareGeo=seedGeoData,runCore=exec}){
 const home=path.join(userData,'proxy');fs.mkdirSync(home,{recursive:true});
 const settingsFile=path.join(home,'preferences.json');
 let prefs={takeover:'system',mode:'default',profileId:'',profiles:[],lan:{enabled:false,port:7890}};
 if(fs.existsSync(settingsFile)) {
   try {
     const data=JSON.parse(fs.readFileSync(settingsFile,'utf8'));
     if(!Array.isArray(data.profiles)||!modes.includes(data.mode)||!['system','tun'].includes(data.takeover))throw Error();
     Object.assign(prefs,data);
   }catch{
     fs.renameSync(settingsFile,path.join(home,'preferences-damaged-'+randomUUID()+'.json'));
     log('proxy','已保留损坏的代理设置副本，请重新选择配置');
   }
 }
 const rules=rulesStore(home,fetchImpl);
 let current,activeTakeover,phase='off',error='',live={},service='未检查',serial=Promise.resolve(),timer,pendingManifest,checkTunnelRelease=false,recoveryPending=false;
 let switching=false,routing=false,switchCapable=false,routingCapable=false,watchRevision=0;
 let generation=0,retryTimer,retryCount=0,poll,stopRequests=0;
 function state(){
   let addresses=[];
   if(phase==='connected' && live.lanPort){
    let interfaces;
    try{interfaces=os.networkInterfaces();}catch{interfaces={};}
    for(const [name,rows] of Object.entries(interfaces)){
     if(activeTakeover==='tun' && name.toLowerCase()==='roytools')continue;
     for(const row of rows||[]){
      if(row.family==='IPv4'&&!row.internal&&!row.address.startsWith('198.18.')&&!row.address.startsWith('169.254.')) addresses.push(row.address);
     }
    }
   }
   const p=prefs.profiles.find(p=>p.id===prefs.profileId);
   return {status:phase,connected:phase==='connected',activeTakeover:activeTakeover||null,recoveryPending,takeover:prefs.takeover,mode:prefs.mode,
     switching:switching||routing,routing,takeoverWarning:live.takeoverWarning||'',reconnecting:phase==='reconnecting',waitingForNetwork:!!live.waitingForNetwork,
     profiles:prefs.profiles.map(({id,name,type})=>({id,name,type})),profileId:prefs.profileId,
     groups:live.groups||[],nodes:live.nodes||[],globalChoices:live.globalChoices||[],selections:{...p?.selections},
     selectedGroup:prefs.mode==='default'?(live.globalChoices?.includes(p?.selections?.GLOBAL)?p.selections.GLOBAL:''):(p?.exit||''),up:live.up||0,down:live.down||0,
     lan:{...prefs.lan,addresses},ruleVersion:rules.version(),error,service};
 }
 function notify(){onChange(state());}
 function selected(id=prefs.profileId){
   const p=prefs.profiles.find(p=>p.id===id);if(!p)throw Error('请先导入并选择代理配置');return p;
 }
 function save(){atomic(settingsFile,JSON.stringify(prefs));}
 function report(e){
   // Never send raw provider URLs, profile contents, credentials or core logs to exported logs.
   error=String(e.message||e).replace(/\b(?:https?|socks5):\/\/\S+/gi,'[地址]').replace(/[A-Za-z]:\\[^\r\n]+/g,'[路径]').slice(0,240);
   log('proxy',error);notify();
 }
 // Stop invalidates queued work immediately, including a retry waiting for
 // the previous core to release WinINet or the service pipe.
 function cancelRetry(){
   generation++;clearTimeout(retryTimer);retryTimer=undefined;retryCount=0;
 }
 function requestStop(){
   stopRequests++;cancelRetry();
 }
 function queueRetry(token){
   if(token!==generation||retryTimer)return;
   phase='reconnecting';error='';
   const delay=Math.min(30000,1000*2**Math.min(5,retryCount++));
   retryTimer=setTimeout(()=>retry(token),delay);
   retryTimer.unref?.();notify();
 }
 function retry(token){
   if(token!==generation||!retryTimer)return;
   clearTimeout(retryTimer);retryTimer=undefined;
   return enqueue(async()=>{
     if(token!==generation||phase!=='reconnecting')return;
     try{await start(rules,token);}
     catch(e){
       if(token!==generation)return;
       if(['NO_UPLINK','TIMEOUT','TUNNEL_LOST','RELEASE_PENDING'].includes(e.code))queueRetry(token);
       else{phase='error';report(e);}
     }
   });
 }
 function lost(c,token,e,restart){
   return enqueue(async()=>{
     if(current!==c||token!==generation)return;
     const coreExited=c.dead;
     try{await stop(restart);}
     catch(err){
       if(restart&&err.code==='RELEASE_PENDING')queueRetry(token);
       else{phase='error';report(err);}
       return;
     }
     if(restart){
       log('proxy',coreExited?'代理核心已退出，正在重新连接':'虚拟网卡未响应，正在重新连接');
       queueRetry(token);
     }else{phase='error';report(e);}
   });
 }
 function watch(c,token){
   let checking=false,refresh=false,lastFailure,failures=0,legacyOnline=false;
   poll=async(resume=false,online=false)=>{
     if(current!==c||token!==generation)return;
     refresh||=resume;
     legacyOnline||=online;
     if(checking||switching||routing)return;
     const revision=watchRevision;
     checking=true;
     const force=refresh;refresh=false;
     try{
       const data=await c.call('status',{resume:force},8000);
       if(current!==c||token!==generation)return;
       if(revision!==watchRevision)return;
       // A status reply can confirm a handover whose original RPC timed out.
       if(switchCapable&&['system','tun'].includes(data.takeover)&&data.takeover!==activeTakeover)acceptTakeover(data);
       live=data;lastFailure=undefined;failures=0;legacyOnline=false;retryCount=0;notify();
     }catch(e){
       if(current!==c||token!==generation||revision!==watchRevision)return;
       // Older installed TUN cores signal an offline uplink as an error.
       // Keep the service and listener alive while that interface returns.
       let reason=e.code;
       if(e.message==='原网络连接已断开，请重新连接代理'){
         live={...live,waitingForNetwork:true,up:0,down:0};notify();
         if(!legacyOnline)return;
         reason='TUNNEL_LOST';
       }
       if(e.message==='Windows系统代理已被更改')reason='PROXY_CHANGED';
       if(e.message==='RoyTools虚拟网卡已断开')reason='TUNNEL_LOST';
       failures=reason===lastFailure?failures+1:1;lastFailure=reason;
       // A late status frame or a failed WinINet read is not evidence
       // that takeover ended. Only act on confirmed, repeated changes.
       if(failures>=3&&(reason==='PROXY_CHANGED'||reason==='TUNNEL_LOST')){
         clearInterval(timer);
         await lost(c,token,e,reason==='TUNNEL_LOST');
       }
     }finally{checking=false;}
   };
   timer=setInterval(poll,1000);timer.unref?.();
 }
 function resume(online=false){
   if(retryTimer)return retry(generation);
   return poll?.(true,online);
 }
 async function stop(restart=false){
   if(!restart)cancelRetry();
   clearInterval(timer);poll=undefined;const c=current;current=null;
   if(c){phase=restart?'reconnecting':'stopping';notify();}
   let stopError;
   try {if(c&&!c.dead)await c.call('stop',{},18000);}catch(e){stopError=e;}
   if((activeTakeover==='tun'||live.tunnelReleasePending||switchCapable) && (stopError||c?.dead))checkTunnelRelease=true;
   if(!stopError&&activeTakeover){activeTakeover=undefined;notify();}
   if(c)await c.dispose();
   live={};activeTakeover=undefined;switchCapable=false;
   try {await recover();if(stopError)log('proxy','核心停止回执中断，已核对网络恢复状态');phase=restart?'reconnecting':'off';notify();}
   catch(e){if(!restart){phase='error';report(e);}throw e;}
 }
 async function start(ruleSource=rules,token){
   if(phase==='connected')return;
   const p=selected(),retrying=token!==undefined;
   if(!retrying){cancelRetry();token=generation;}
   phase=retrying?'reconnecting':'starting';error='';notify();
   const tun=prefs.takeover==='tun', started=performance.now();
   let c;
   try{
    await recover();
    await prepareGeo(home);
    if(token!==generation)return;
    // Windows strict-route permits the service image in WFP. Run the ordinary user's
    // routing process from the same installed image so its bound DNS sockets also qualify.
    const installed=path.join(process.env.ProgramW6432||process.env.ProgramFiles,'RoyToolsTunnel','RoyTools-Core.exe');
    const exists=fs.existsSync(installed);
    if(tun&&!exists)throw Error('请先在设置中授权安装RoyTools代理服务');
    switchCapable=routingCapable=false;
    if(exists){
      try{
        const reply=await runCore(installed,['capabilities'],{windowsHide:true,timeout:5000});
        const caps=new Set(reply.stdout.trim().split(/\s+/));
        routingCapable=caps.has('set-routing-v1');
        switchCapable=caps.has('switch-takeover-v1')&&routingCapable;
      }catch{/* A previous service still supports starting directly in TUN mode. */}
    }
    if(token!==generation)return;
    const program=tun||switchCapable?installed:executable;
    if(program===executable)routingCapable=true;
    c=new Core(home,()=>{
      if(current===c&&phase==='connected')lost(c,token,Error('代理核心已退出'),true);
    },program);
    current=c;
    const profile=routingProfile(ruleSource,prefs.mode,p);
    live=await c.call(tun?'start-tun':'start',{takeover:prefs.takeover,profile});
    if(tun)service='已就绪';
    activeTakeover=prefs.takeover;
    if(token!==generation)return;
    phase='connected';watch(c,token);notify();
    log('proxy',tun?'RoyTools虚拟网卡已就绪，用时'+Math.round(performance.now()-started)+'ms':'代理已连接');
   }catch(e){
    if(current===c)current=null;
    if(c)await c.dispose();
    live={};
    if(!retrying){phase='error';if(e.code!=='NO_UPLINK')notify();}
    if(tun && e.message==='未知代理操作')throw Error('RoyTools代理服务需要升级，请在设置中选择「授权或修复」');
    throw e;
   }
 }
 function acceptTakeover(data){
   live=data;
   activeTakeover=prefs.takeover=data.takeover;
   if(activeTakeover==='tun')service='已就绪';
   error='';
   // Do not undo a successful OS handover if writing preferences fails.
   try{save();}catch{report(Error('接管方式已切换，但无法保存启动偏好'));}
 }
 async function changeTakeover(takeover){
   if(takeover===prefs.takeover)return state();
   if(phase!=='connected')return mutate(()=>{prefs.takeover=takeover;});
   if(!switchCapable)throw Error('请先在设置中授权或修复代理服务，再重新连接一次。当前连接已保留');
   const c=current;
   switching=true;watchRevision++;error='';notify();
   try{
     let data;
     try{data=await c.call('switch-takeover',{takeover},60000);}
     catch(e){
       if(e.code!=='TIMEOUT')throw e;
       data=await c.call('status',{},8000);
       if(data.takeover!==takeover)throw e;
     }
     if(data?.takeover!==takeover)throw Error('核心尚未确认接管方式，正在核对状态');
     acceptTakeover(data);
     log('proxy',takeover==='tun'?'已切换到TUN模式':'已切换到系统代理');
   }finally{switching=false;notify();}
   return state();
 }
 async function recover(){
   if(checkTunnelRelease||fs.existsSync(path.join(home,'wininet-lease.json'))) {
     recoveryPending=true;
     try{await runCore(executable,[checkTunnelRelease?'recover-tun':'recover',home],{windowsHide:true,timeout:10000});checkTunnelRelease=false;}
     catch(e){
       if(e.code===2||e.code===3)throw Object.assign(Error(e.code===2?'RoyTools虚拟网卡尚未释放，请稍后重试':'无法确认RoyTools虚拟网卡是否已释放，请重试'),{code:'RELEASE_PENDING'});
       throw Error('Windows系统代理尚未恢复，恢复记录已保留，请重试退出');
     }
   }
   recoveryPending=false;
 }
 async function normalize(body){
   // Always run conversion and validation in a separate unprivileged core.
   // No listeners, live configuration or network settings change during import.
   const c=new Core(path.join(home,'validation'));
   try{
     return await c.call('normalize-subscription',{profile:body});
   }catch(e){
     if(e.message==='未知代理操作'){
       // Older development trees can still validate a complete Clash profile.
       try{await c.call('inspect',{profile:body});}catch{throw Error('请先重新构建代理核心，以识别更多订阅格式');}
       return {body,format:'Clash YAML'};
     }
     throw e;
   }finally{await c.dispose();}
 }
 function routingProfile(source,mode,p){
   return {mode,subscriptionYAML:p.body,profileID:p.id,groupSelections:p.selections||{},
     selectedGroup:p.exit||'',...source.policy(mode),lanPort:prefs.lan.enabled?prefs.lan.port:0};
 }
 // A routing change owns neither the system proxy nor the TUN service.
 // Publish preferences and the new music endpoint only after the core accepts it.
 async function changeRouting({mode=prefs.mode,exit,candidate}){
   if(!candidate&&mode===prefs.mode&&(exit===undefined||exit===(selected().exit||'')))return state();
   if(phase!=='connected')return mutate(()=>{prefs.mode=mode;});
   if(!routingCapable)throw Error('当前代理服务不支持在线切换分流，请在设置中升级服务。当前连接已保留');
   const c=current,p=selected(),oldMode=prefs.mode,oldExit=p.exit;
   const profile=routingProfile(candidate||rules,mode,p);
   if(exit!==undefined)profile.selectedGroup=exit;
   routing=true;watchRevision++;error='';notify();
   let applied=false;
   try{
     const data=await c.call('set-routing',{profile},60000);
     if(current!==c||c.dead)throw Error('代理核心已退出');
     applied=true;
     if(data?.mode!==mode)throw Error('核心没有确认新分流模式');
     if(candidate)candidate.commit();
     else{
       prefs.mode=mode;
       if(exit!==undefined)p.exit=exit;
       save();
     }
     live=data;
   }catch(e){
     prefs.mode=oldMode;p.exit=oldExit;
     // A timeout has an unknown result. FIFO dispatch makes a compensating
     // request safe even when both policies have the same version number.
     if((applied||e.code==='TIMEOUT')&&current===c&&!c.dead){
       try{live=await c.call('set-routing',{profile:routingProfile(rules,oldMode,p)},60000);}
       catch{throw Error('无法确认当前分流规则，代理设置未保存，请检查核心状态');}
     }
     throw e;
   }finally{routing=false;notify();}
   return state();
 }
 async function updateRules(){
   const m=pendingManifest||await rules.remote();
   pendingManifest=undefined;
   const candidate=await rules.prepare(m);
   if(!candidate)return;
   // Validate every downloaded mode with Mihomo without interrupting the active connection.
   // The fixture has no remote providers, LAN listener, system proxy or TUN.
   const validation=await fs.promises.mkdtemp(path.join(home,'verify-rules-'));
   try{
     await prepareGeo(validation,home);
     for(const mode of ['rule','ai','music']){
       const core=new Core(validation);
       try{
         await core.call('start',{takeover:'fixture',profile:{mode,subscriptionYAML:'rules: ["MATCH,DIRECT"]',...candidate.policy(mode)}});
       }finally{await core.dispose();}
     }
   }finally{await fs.promises.rm(validation,{recursive:true,force:true});}
   if(phase!=='connected'||!['rule','ai','music'].includes(prefs.mode)){candidate.commit();return;}
   await changeRouting({candidate});
 }
 async function mutate(fn,{reconnect=false}={}){
   const old=structuredClone(prefs),wasOn=phase==='connected';
   try {
     fn();
     if(reconnect && wasOn){await stop();await start();}
     save();
   }catch(e){
     prefs=old;
     if(reconnect&&wasOn&&phase!=='connected'){try{await start();}catch{phase='error';}}
     throw e;
   }
   notify();return state();
 }
 async function readProfileFile(filename){
   if(typeof filename!=='string'||!path.isAbsolute(filename)||!/\.(ya?ml|conf|json|txt)$/i.test(filename))throw Error('请选择代理配置或节点文件');
   const stat=await fs.promises.stat(filename);
   if(!stat.isFile()||stat.size>profileLimit)throw Error('配置文件不存在或过大');
   const text=bodyText(await fs.promises.readFile(filename));
   // Files and downloaded documents are data. Only a pasted URL can begin a request.
   const result=await loadSource({text},subscriptionFetch,normalize);
   return {...result,type:'file',name:path.basename(filename,path.extname(filename))};
 }
 async function importBatch(entries,name){
   if(!entries.length)throw Error('暂时没有可以更新的订阅');
   const results=[],failures=[];
   let next=0;
   async function worker(){
     while(next<entries.length){
       const index=next++,entry=entries[index];
       try{
         const result=entry.path?await readProfileFile(entry.path):await loadSource(entry,subscriptionFetch,normalize);
         results[index]={...result,item:entry.item};
       }catch(e){failures[index]=e.message||'无法识别配置';}
     }
   }
   await Promise.all(Array.from({length:Math.min(2,entries.length)},worker));
   const ready=results.filter(Boolean);
   const issues=failures.map((message,i)=>'第'+(i+1)+'个订阅源：'+message).filter(Boolean);
   if(!ready.length)throw Error(entries.length===1?failures[0]:issues.slice(0,3).join('。'));
   const reconnect=ready.some(r=>r.item&&r.item.id===prefs.profileId&&r.item.body!==r.body);
   const state=await mutate(()=>{
     error=issues.slice(0,3).join('。');
     for(const [i,result] of ready.entries()){
       const {item,type,url,body}=result;
       if(item){
         Object.assign(item,{type,url,body});
         if(name?.trim())item.name=name.trim().slice(0,100);
       }else{
         const id=randomUUID();
         const title=name?.trim()?(name.trim()+(entries.length>1?' '+(i+1):'')):result.name;
         prefs.profiles.push({id,name:title.slice(0,100),type,body,url,selections:{}});
         if(!prefs.profileId)prefs.profileId=id;
       }
     }
   },{reconnect});
   return {...state,error:issues.length?issues.slice(0,3).join('。'):state.error,importInfo:{
     profileCount:ready.length,failed:issues.length,format:ready.length===1?ready[0].format:'多份配置',
     nodeCount:ready.reduce((total,r)=>total+r.nodeCount,0),skipped:ready.reduce((total,r)=>total+r.skipped,0)
   }};
 }
 function enqueue(fn){const task=serial.then(fn);serial=task.catch(()=>{});return task;}
 async function run(action,p){
   switch(action){
    case 'start':
      try{await start();}
      catch(e){if(e.code!=='NO_UPLINK')throw e;queueRetry(generation);}
      break;
    case 'stop':await stop();error='';break;
    case 'setTakeover':
      if(!['system','tun'].includes(p.takeover))throw Error('接管方式无效');
      return changeTakeover(p.takeover);
    case 'setMode':
      if(!modes.includes(p.mode))throw Error('分流模式无效');
      return changeRouting({mode:p.mode});
    case 'importFile':return importBatch([{path:p.path}],p.name);
    case 'importUrl':return importBatch(parseSources(p.url),p.name);
    case 'selectProfile':selected(p.id);return mutate(()=>{prefs.profileId=p.id;},{reconnect:p.id!==prefs.profileId});
    case 'editProfile':{
      const item=selected(p.id);
      if(p.path&&item.type==='file')return importBatch([{item,path:p.path}],p.name);
      if(p.url&&item.type!=='file'){
        const entries=parseSources(p.url);
        if(entries.length!==1)throw Error('编辑配置时只能指定一个订阅源');
        return importBatch([{...entries[0],item}],p.name);
      }
      return mutate(()=>{item.name=String(p.name||'').trim().slice(0,100)||item.name;});
    }
    case 'removeProfile':{
      const item=selected(p.id);if(item.id===prefs.profileId&&(phase==='connected'||phase==='reconnecting'))await stop();
      return mutate(()=>{prefs.profiles=prefs.profiles.filter(x=>x.id!==item.id);if(prefs.profileId===item.id)prefs.profileId=prefs.profiles[0]?.id||'';});
    }
    case 'updateProfiles':{
      const items=p.id?[selected(p.id)]:prefs.profiles.filter(x=>x.type==='url');
      return importBatch(items.filter(item=>item.type==='url').map(item=>({item,url:item.url})));
    }
    case 'setNode':{
      if(!current||phase!=='connected')throw Error('请先连接代理');
      const data=await current.call('select',{group:p.group,node:p.node});
      return mutate(()=>{live=data;const item=selected();item.selections??={};item.selections[p.group]=p.node;});
    }
    case 'setExit':{
      if(!current||phase!=='connected')throw Error('请先连接代理');
      if(prefs.mode==='direct')throw Error('直连模式无需选择出口');
      const item=selected();
      if(prefs.mode==='default'){
        if(!live.globalChoices?.includes(p.group))throw Error('该出口不在服务商的全局选择中');
        const data=await current.call('select',{group:'GLOBAL',node:p.group});
        return mutate(()=>{live=data;item.selections??={};item.selections.GLOBAL=p.group;});
      }
      if(p.group&&![...(live.nodes||[]),...(live.groups||[]).map(g=>g.name)].includes(p.group))throw Error('请选择当前配置内的出口');
      return changeRouting({exit:p.group||''});
    }
    case 'restoreDefaults':{
      if(prefs.mode!=='default')throw Error('请在默认模式下恢复服务商选择');
      const item=selected();
      if(current&&phase==='connected'){
        if(!routingCapable)throw Error('请先升级代理服务，当前连接已保留');
        watchRevision++;
        live=await current.call('restore-defaults');
      }
      return mutate(()=>{item.selections={};});
    }
    case 'latency':if(!current)throw Error('请先连接代理');return current.call('latency',{group:p.group,node:p.node});
    case 'setLan':{
      const port=Number(p.port??prefs.lan.port);if(!Number.isInteger(port)||port<1||port>65535)throw Error('端口应为1至65535');
      return mutate(()=>{prefs.lan={enabled:p.enabled??prefs.lan.enabled,port};},{reconnect:true});
    }
    case 'checkRules':{
      pendingManifest=await rules.remote();const kind=rules.updateKind(pendingManifest);
      return {available:!!kind,repair:kind==='repair',version:kind?pendingManifest.version:rules.version(),notes:String(pendingManifest.notes||'').slice(0,2000)};
    }
    case 'updateRules':{
      await updateRules();break;
    }
    case 'serviceStatus':service=await readService();break;
    case 'installService':
      if(current&&(switchCapable||activeTakeover==='tun'))throw Error('请先关闭代理，再授权或修复代理服务');
      await installService();service=await readService();break;
    default:throw Error('未知代理操作');
   }
   notify();return state();
 }
 serial=recover().catch(e=>{phase='error';report(e);});
 return {state,resume,musicProxy:()=>phase==='connected'?live.musicProxy||null:null,
   invoke:(action,p={})=>{
     if(action==='stop')requestStop();
     const latestStop=stopRequests;
     return action==='latency'?run(action,p||{}):enqueue(async()=>{
       if(action==='start'&&latestStop!==stopRequests)return state();
       try{return await run(action,p||{});}catch(e){report(e);throw Error(error);}
     });
   },
   stop:()=>{requestStop();return enqueue(()=>stop());}};
}
module.exports={createProxy};
