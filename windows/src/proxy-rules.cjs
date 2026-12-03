const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const remote = 'https://raw.githubusercontent.com/Roylyl/RoyTools/main/';
const semver = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
function compare(a,b) {
  const left=a.split('.').map(Number), right=b.split('.').map(Number);
  return left[0]-right[0] || left[1]-right[1] || left[2]-right[2];
}
async function fetchLimited(url, limit, fetchImpl=fetch) {
  const signal=AbortSignal.timeout(30000);
  let response;
  for(let redirects=0;redirects<=5;redirects++){
    if(new URL(url).protocol!=='https:')throw Error('地址须使用HTTPS');
    response=await fetchImpl(url,{signal,cache:'no-store',redirect:'manual'});
    if(![301,302,303,307,308].includes(response.status))break;
    const location=response.headers.get('location');await response.body?.cancel();
    if(!location||redirects===5)throw Error('订阅重定向无效');
    url=new URL(location,url).href;
  }
  if (!response.ok || new URL(response.url||url).protocol!=='https:') throw Error('下载失败，请检查地址和网络');
  const reader=response.body.getReader();const chunks=[];let length=0;
  try {
    while (true) {
      const {done,value}=await reader.read();if(done) break;
      length+=value.byteLength;
      if (length>limit) throw Error('文件超过允许的大小');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); }
  return Buffer.concat(chunks);
}
function validMusicDomain(domain) {
  if (typeof domain !== 'string' || domain.length > 253 || /[^a-z0-9.-]/.test(domain)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && /^(?:[a-z]+|xn--[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/.test(labels.at(-1));
}
function manifest(data) {
  const m=JSON.parse(data);
  if (!m || typeof m!=='object' || Array.isArray(m)) throw Error('规则清单格式无效');
  if (!Object.hasOwn(m,'music')) m.music={domainSuffixes:['roylyl.github.io','raw.githubusercontent.com']};
  const domains=m.music?.domainSuffixes;
  if (!semver.test(m.version)|| !Number.isSafeInteger(m.bytes)||m.bytes<1||m.bytes>16*1024**2||
      !/^[a-f0-9]{64}$/.test(m.sha256)||!Array.isArray(domains)||!domains.length||domains.length>32||
      Object.keys(m.music).length!==1||new Set(domains).size!==domains.length||!domains.every(validMusicDomain)) throw Error('规则清单格式无效');
  return m;
}
function validate(body,m) {
  if (body.length!==m.bytes||crypto.createHash('sha256').update(body).digest('hex')!==m.sha256) throw Error('规则包与版本清单不一致');
  const b=JSON.parse(body);if (b.version!==m.version||b.ai?.rules?.at(-1)!=='MATCH,DIRECT') throw Error('规则包版本或AI回退规则无效');
  for(const key of ['ai','rule']){
    const {rules,providers}=b[key];
    if(!Array.isArray(rules)||!rules.length||rules.length>10000||!rules.at(-1).startsWith('MATCH,')||!providers||Object.keys(providers).length>100)throw Error('规则包不完整');
    for(const [name,data] of Object.entries(providers))if(!/^direct-\d\d\.txt$/.test(name)||typeof data!=='string'||!data.trim()||data.length>8*1024**2||/[^a-zA-Z0-9_.*+\-\r\n\t ]/.test(data))throw Error('引用规则无效');
    const types=new Set(['DOMAIN','DOMAIN-SUFFIX','DOMAIN-KEYWORD','DOMAIN-WILDCARD','IP-CIDR','IP-CIDR6','GEOIP','GEOSITE','RULE-SET','MATCH','PROCESS-NAME','DST-PORT','SRC-IP-CIDR','SRC-PORT','NETWORK']);
    for(const [i,rule] of rules.entries()) {
      if(typeof rule!=='string'||rule.length>4096||/[\r\n]/.test(rule))throw Error('分流规则无效');
      const fields=rule.split(',');
      if(fields.length<2||!types.has(fields[0])||fields.some(value=>!value.trim())||(fields[0]==='MATCH'&&(i!==rules.length-1||fields.length!==2)))throw Error('分流规则无效');
      const prefix='roytools-'+key+'-';
      if(fields[0]==='RULE-SET' && (fields.length!==3||!fields[1].startsWith(prefix)||!Object.hasOwn(providers,fields[1].slice(prefix.length)+'.txt')))throw Error('缺少分流规则文件');
    }
  }
  return b;
}
function atomic(file,bytes){
 const tmp=file+'.'+crypto.randomUUID()+'.tmp';
 try {fs.writeFileSync(tmp,bytes,{mode:0o600});fs.renameSync(tmp,file);}
 finally {fs.rmSync(tmp,{force:true});}
}
function policyFields(mode,info,bundle){
 if(mode==='music')return {rulesVersion:info.version,musicDomains:info.music.domainSuffixes};
 return {rulesVersion:info.version,rules:bundle[mode].rules,providers:bundle[mode].providers};
}
function rulesStore(home,fetchImpl,root=path.resolve(__dirname,'../..')){
 const cache=path.join(home,'routing-cache.json');
 let base;
 try {base=manifest(fs.readFileSync(path.join(root,'routing-version.json')));}catch{/* Other modes work without repository rules. */}
 let current=base,bundle,broken=false;
 if(fs.existsSync(cache))try {
   const record=JSON.parse(fs.readFileSync(cache));
   const m=manifest(record.manifest);
   if(!base||compare(m.version,base.version)>=0){bundle=validate(Buffer.from(record.body),m);current=m;}
 }catch {/* Bundled rules remain available when a prior cache cannot be opened. */}
 function localBundle(){
   if(!bundle && !broken){
     try{bundle=validate(fs.readFileSync(path.join(root,'routing-rules.json')),current);}
     catch{broken=true;}
   }
   return bundle;
 }
 function updateKind(m){
   if(!current)return 'update';
   const order=compare(m.version,current.version);
   if(order>0)return 'update';
   if(localBundle())return null;
   if(order===0)return 'repair';
   throw Error('本地规则包损坏，仓库仅提供旧版本，暂时无法修复');
 }
 return {
  version:()=>current?.version,
  updateKind,
  policy(mode){
    if(!['rule','music','ai'].includes(mode))return {};
    if(!current)throw Error('本地规则清单不可用，请检查规则更新');
    if(mode!=='music'&&!localBundle())throw Error('本地规则包缺失或损坏，请检查规则更新');
    return policyFields(mode,current,bundle);
  },
  async remote(){return manifest(await fetchLimited(remote+'routing-version.json?check='+Date.now(),65536,fetchImpl));},
  async prepare(m){
    if(!updateKind(m))return null;
    const body=await fetchLimited(remote+'routing-rules.json?check='+Date.now(),m.bytes,fetchImpl);
    const validated=validate(body,m);
    return {
      policy:mode=>policyFields(mode,m,validated),
      commit(){
        atomic(cache,JSON.stringify({manifest:JSON.stringify(m),body:body.toString('utf8')}));
        bundle=validated;current=m;broken=false;
      }
    };
  }
 };
}
module.exports={rulesStore,atomic,compare,fetchLimited};
