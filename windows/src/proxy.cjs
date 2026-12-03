const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash,randomUUID} = require('node:crypto');
const {execFile,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {ProxyCore,executable} = require('./proxy-rpc.cjs');
const {rulesStore,atomic,fetchLimited} = require('./proxy-rules.cjs');
const {seedGeoData} = require('./proxy-geodata.cjs');
const exec = promisify(execFile);
const modes=['default','rule','music','ai','global','direct'];
const profileLimit=12*1024**2;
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
function createProxy({userData,log=()=>{},onChange=()=>{},fetchImpl=fetch}){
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
 let current,activeTakeover,phase='off',error='',live={},service='未检查',serial=Promise.resolve(),timer,checking=false,pendingManifest,checkTunnelRelease=false,recoveryPending=false;
 function state(){
   let addresses=[];
   if(phase==='connected' && live.lanPort){
    for(const [name,rows] of Object.entries(os.networkInterfaces())){
     if(activeTakeover==='tun' && name.toLowerCase()==='roytools')continue;
     for(const row of rows||[]){
      if(row.family==='IPv4'&&!row.internal&&!row.address.startsWith('198.18.')&&!row.address.startsWith('169.254.')) addresses.push(row.address);
     }
    }
   }
   const p=prefs.profiles.find(p=>p.id===prefs.profileId);
   return {status:phase,connected:phase==='connected',activeTakeover:activeTakeover||null,recoveryPending,takeover:prefs.takeover,mode:prefs.mode,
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
 async function stop(){
   clearInterval(timer);const c=current;current=null;
   if(c){phase='stopping';notify();}
   let stopError;
   try {if(c&&!c.dead)await c.call('stop',{},18000);}catch(e){stopError=e;}
   if(activeTakeover==='tun' && (stopError||c?.dead))checkTunnelRelease=true;
   if(!stopError&&activeTakeover){activeTakeover=undefined;notify();}
   if(c)await c.dispose();
   live={};activeTakeover=undefined;
   try {await recover();if(stopError)log('proxy','核心停止回执中断，已核对网络恢复状态');phase='off';notify();}
   catch(e){phase='error';report(e);throw e;}
 }
 async function start(ruleSource=rules){
   if(phase==='connected')return;
   const p=selected();phase='starting';error='';notify();
   const tun=prefs.takeover==='tun', started=performance.now();
   let c;
   try{
    await recover();
    await seedGeoData(home);
    // Windows strict-route permits the service image in WFP. Run the ordinary user's
    // routing process from the same installed image so its bound DNS sockets also qualify.
    const program=tun?path.join(process.env.ProgramW6432||process.env.ProgramFiles,'RoyToolsTunnel','RoyTools-Core.exe'):executable;
    if(tun && !fs.existsSync(program))throw Error('请先在设置中授权安装RoyTools代理服务');
    c=new ProxyCore(home,()=>{if(current===c){if(activeTakeover==='tun')checkTunnelRelease=true;recoveryPending=!!activeTakeover;activeTakeover=undefined;current=null;clearInterval(timer);phase='error';live={};report(Error('代理核心已退出'));enqueue(recover).then(notify,report);}},program);
    current=c;
    const profile={mode:prefs.mode,subscriptionYAML:p.body,profileID:p.id,
      groupSelections:p.selections||{},selectedGroup:p.exit||'',...ruleSource.policy(prefs.mode),
      lanPort:prefs.lan.enabled?prefs.lan.port:0};
    live=await c.call(tun?'start-tun':'start',{takeover:prefs.takeover,profile});
    if(tun)service='已就绪';
    activeTakeover=prefs.takeover;phase='connected';notify();
    log('proxy',tun?'RoyTools虚拟网卡已就绪，用时'+Math.round(performance.now()-started)+'ms':'代理已连接');
    timer=setInterval(async()=>{
     if(checking||current!==c)return;checking=true;
     try{const data=await c.call('status',{},8000);if(current===c){live=data;notify();}}
     catch(e){if(current===c)enqueue(async()=>{if(current!==c)return;await stop();phase='error';report(e);}).catch(()=>{});}
     finally{checking=false;}
    },1000);timer.unref();
   }catch(e){
    if(current===c)current=null;
    if(c)await c.dispose();
    phase='error';live={};notify();
    if(tun && e.message==='未知代理操作')throw Error('RoyTools代理服务需要升级，请在设置中选择「授权或修复」');
    throw e;
   }
 }
 async function recover(){
   if(checkTunnelRelease||fs.existsSync(path.join(home,'wininet-lease.json'))) {
     recoveryPending=true;
     try{await exec(executable,[checkTunnelRelease?'recover-tun':'recover',home],{windowsHide:true,timeout:10000});checkTunnelRelease=false;}
     catch(e){
       if(e.code===2)throw Error('RoyTools虚拟网卡尚未释放，请稍后重试');
       if(e.code===3)throw Error('无法确认RoyTools虚拟网卡是否已释放，请重试');
       throw Error('Windows系统代理尚未恢复，恢复记录已保留，请重试退出');
     }
   }
   recoveryPending=false;
 }
 async function inspect(body){
   if(!body||Buffer.byteLength(body)>profileLimit)throw Error('配置为空或过大');
   const c=new ProxyCore(path.join(home,'validation'));try{await c.call('inspect',{profile:body});}finally{await c.dispose();}
 }
 async function updateRules(){
   const m=pendingManifest||await rules.remote();
   pendingManifest=undefined;
   const candidate=await rules.prepare(m);
   if(!candidate)return;
   // Validate every downloaded mode with Mihomo before interrupting an active connection.
   // The fixture has no remote providers, LAN listener, system proxy or TUN.
   const validation=await fs.promises.mkdtemp(path.join(home,'verify-rules-'));
   try{
     await seedGeoData(validation,home);
     for(const mode of ['rule','ai','music']){
       const core=new ProxyCore(validation);
       try{
         await core.call('start',{takeover:'fixture',profile:{mode,subscriptionYAML:'rules: ["MATCH,DIRECT"]',...candidate.policy(mode)}});
       }finally{await core.dispose();}
     }
   }finally{await fs.promises.rm(validation,{recursive:true,force:true});}
   if(phase!=='connected'||!['rule','ai','music'].includes(prefs.mode)){candidate.commit();return;}
   try{
     await stop();
     await start(candidate);
     candidate.commit();
   }catch(updateError){
     try{
       if(current)await stop();
       await start();
     }catch(restoreError){
       throw Error('规则更新失败，旧规则已保留，代理未恢复：'+restoreError.message);
     }
     throw Error('规则更新失败，已恢复之前的代理连接：'+updateError.message);
   }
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
 async function downloadSubscription(url){
   let u;try{u=new URL(url);}catch{throw Error('请输入完整的HTTPS订阅地址');}
   if(u.protocol!=='https:')throw Error('订阅地址须使用HTTPS');
   let buf;try{buf=await fetchLimited(u.href,profileLimit,fetchImpl);}catch{throw Error('无法下载订阅，请检查地址和网络');}
   const body=buf.toString('utf8');await inspect(body);return body;
 }
 async function readProfileFile(filename){
   if(typeof filename!=='string'||!path.isAbsolute(filename)||!/\.(ya?ml|conf)$/i.test(filename))throw Error('请选择YAML配置文件');
   const stat=await fs.promises.stat(filename);
   if(!stat.isFile()||stat.size>profileLimit)throw Error('配置文件不存在或过大');
   const body=await fs.promises.readFile(filename,'utf8');await inspect(body);return body;
 }
 function enqueue(fn){const task=serial.then(fn);serial=task.catch(()=>{});return task;}
 async function run(action,p){
   switch(action){
    case 'start':await start();break;
    case 'stop':await stop();error='';break;
    case 'setTakeover':
      if(!['system','tun'].includes(p.takeover))throw Error('接管方式无效');
      return mutate(()=>{prefs.takeover=p.takeover;},{reconnect:p.takeover!==prefs.takeover});
    case 'setMode':
      if(!modes.includes(p.mode))throw Error('分流模式无效');
      return mutate(()=>{prefs.mode=p.mode;},{reconnect:p.mode!==prefs.mode});
    case 'importFile':
    case 'importUrl': {
      const remote=action==='importUrl';let body,name;
      if(remote){body=await downloadSubscription(p.url);name=new URL(p.url).hostname;}else{
       body=await readProfileFile(p.path);name=path.basename(p.path,path.extname(p.path));
      }
      const id=randomUUID();
      return mutate(()=>{prefs.profiles.push({id,name:String(p.name||name).trim().slice(0,100),type:remote?'url':'file',body,url:remote?p.url:undefined,selections:{}});if(!prefs.profileId)prefs.profileId=id;});
    }
    case 'selectProfile':selected(p.id);return mutate(()=>{prefs.profileId=p.id;},{reconnect:p.id!==prefs.profileId});
    case 'editProfile':{
      const item=selected(p.id);const name=String(p.name||item.name).trim().slice(0,100);
      let body;if(p.url&&item.type==='url'&&p.url!==item.url)body=await downloadSubscription(p.url);
      if(p.path&&item.type==='file')body=await readProfileFile(p.path);
      return mutate(()=>{item.name=name;if(body){item.body=body;if(item.type==='url')item.url=p.url;}},{reconnect:!!body&&item.id===prefs.profileId});
    }
    case 'removeProfile':{
      const item=selected(p.id);if(item.id===prefs.profileId&&phase==='connected')await stop();
      return mutate(()=>{prefs.profiles=prefs.profiles.filter(x=>x.id!==item.id);if(prefs.profileId===item.id)prefs.profileId=prefs.profiles[0]?.id||'';});
    }
    case 'updateProfiles':{
      const items=p.id?[selected(p.id)]:prefs.profiles.filter(x=>x.type==='url');
      const updated=[];for(const item of items)if(item.type==='url')updated.push([item,await downloadSubscription(item.url)]);
      return mutate(()=>{for(const [item,body] of updated)item.body=body;},{reconnect:updated.some(([item])=>item.id===prefs.profileId)});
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
      return mutate(()=>{item.exit=p.group||'';},{reconnect:p.group!==item.exit});
    }
    case 'restoreDefaults':{
      if(prefs.mode!=='default')throw Error('请在默认模式下恢复服务商选择');
      const item=selected();return mutate(()=>{item.selections={};},{reconnect:true});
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
      if(prefs.takeover==='tun'&&phase==='connected')await stop();
      await installService();service=await readService();break;
    default:throw Error('未知代理操作');
   }
   notify();return state();
 }
 serial=recover().catch(e=>{phase='error';report(e);});
 return {state,musicProxy:()=>phase==='connected'?live.musicProxy||null:null,
   invoke:(action,p={})=>action==='latency'?run(action,p||{}):enqueue(async()=>{try{return await run(action,p||{});}catch(e){report(e);throw Error(error);}}),
   stop:()=>enqueue(stop)};
}
module.exports={createProxy};
