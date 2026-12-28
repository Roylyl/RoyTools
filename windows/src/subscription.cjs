'use strict';
const {fetchLimited}=require('./proxy-rules.cjs');
const {version}=require('../package.json');

const limit=12*1024**2;
const headers={
  'User-Agent':'Clash.Meta RoyTools/'+version,
  Accept:'application/yaml, text/yaml, application/json, text/plain, */*;q=0.5'
};
const web=/^https?:\/\//i;
const wrapper=/^(?:clash(?:meta|-verge(?:-rev)?)?|clashmi|mihomo|flclash|stash|sing-box|v2rayng|v2rayn|hiddify|v2raytun|surge|shadowrocket|sub|ssconf):\/\//i;

function decode(value){
  try{return decodeURIComponent(value);}catch{throw Error('分享链接编码不完整，请重新复制');}
}
function fromBase64(text){
  const raw=text.replace(/\s/g,'');
  if(!raw||raw.length%4===1||!/^[\w+/-]+={0,2}$/.test(raw))return '';
  return Buffer.from(raw,'base64').toString('utf8').trim();
}
function bodyText(buf){
  if(!buf.length||buf.length>limit)throw Error('配置为空或超过12MB');
  const encoding=buf[0]===255&&buf[1]===254?'utf-16le':buf[0]===254&&buf[1]===255?'utf-16be':'utf-8';
  try{return new TextDecoder(encoding,{fatal:true}).decode(buf);}
  catch{throw Error('订阅编码无法识别，请使用UTF-8或UTF-16文本');}
}
function fragment(value){
  try{return decodeURIComponent(value.replace(/%(?![a-f0-9]{2})/gi,"%25"));}catch{return value;}
}
function label(value){
  return String(value||'').replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,100);
}
function remote(raw,name){
  let url;
  try{url=new URL(raw.replace(/&amp;/gi,'&'));}catch{throw Error('订阅地址无效，请检查是否复制完整');}
  if(!web.test(raw)||!url.hostname||url.username||url.password||/[\s\\]/.test(raw.split('#')[0]))throw Error('请输入完整的HTTP或HTTPS订阅地址');
  const title=name||fragment(url.hash.slice(1));
  url.hash='';
  return {url:url.href,name:label(title)||url.hostname};
}

// Unwrap only explicit user input. Never follow installation links or another
// subscription embedded in a server response. Preserve signed query bytes.
function source(line,depth=0,name=''){
  if(depth>3)throw Error('订阅链接嵌套过多');
  let value=line.trim().replace(/^<([^<>]+)>$/,'$1');
  if(/^[a-z][a-z0-9+.-]*%3a%2f%2f/i.test(value))value=decode(value);
  if(web.test(value)){
    // A complete HTTP proxy URI with credentials and a port is a local node,
    // not a subscription endpoint. Never send those credentials as HTTP auth.
    if(/^https?:\/\/[^/?#\s]+@(?:\[[^\]]+\]|[^:/\s]+):\d+\/?(?:[?#].*)?$/i.test(value))return {text:value};
    return remote(value,name);
  }
  if(!wrapper.test(value))return {text:value};
  const [prefix,...rest]=value.split('#');
  const title=name||fragment(rest.join('#'));
  const payload=prefix.slice(prefix.indexOf('://')+3);
  if(/^ssconf:/i.test(value))return remote('https://'+payload,title);
  if(/^sub:\/\//i.test(value)||/^shadowrocket:\/\/add\//i.test(value)){
    const nested=payload.replace(/^add\//i,'');
    if(web.test(nested)||wrapper.test(nested))return source(nested,depth+1,title);
    const encoded=nested.split('?')[0];
    const decoded=decode(encoded);
    const link=web.test(decoded)?decoded:fromBase64(decoded);
    if(!link||!/^[a-z][\w+.-]*:\/\//i.test(link))throw Error('无法读取分享链接，请复制原始订阅地址');
    return source(link,depth+1,title);
  }
  if(/^(?:hiddify|v2raytun):\/\/import\//i.test(value))return source(payload.slice(7),depth+1,title);
  const at=payload.indexOf('?');
  const verb=payload.slice(0,at).replace(/^\/+|\/+$/g,'');
  if(at<0||!/^(?:install-config|install-sub|import-remote-profile|import|add-subscription|addprofile)$/i.test(verb)){
    throw Error('无法识别一键导入链接，请复制原始订阅地址');
  }
  const query=payload.slice(at+1).replace(/&amp;/gi,'&');
  const params=new URLSearchParams(query);
  const urlParam=/(?:^|&)(?:url|config|link)=([^&]+)/i.exec(query);
  if(!urlParam)throw Error('一键导入链接中缺少订阅地址');
  // Some clients send an unescaped nested URL. Do not lose &token or
  // translate literal + signs to spaces as URLSearchParams would.
  let target=urlParam[1];
  if(web.test(target))target=query.slice(urlParam.index+urlParam[0].length-target.length).replace(/&name=[^&]*$/i,'');
  else target=decode(target);
  if(!web.test(target)&&!wrapper.test(target))throw Error('一键导入链接中的订阅地址无效');
  return source(target,depth+1,title||params.get('name')||'');
}

function parseSources(input){
  if(typeof input!=='string'||Buffer.byteLength(input)>limit)throw Error('配置为空或超过12MB');
  let text=input.trim();
  if(!text)throw Error('请输入订阅地址或节点内容');
  const isLink=/^(?:[a-z][\w+.-]*(?::\/\/|%3a%2f%2f)|<https?:\/\/)/i;
  const split=value=>value.split(/\r\n?|\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#')&&!s.startsWith('//'));
  // Only a user paste can unwrap an encoded subscription address. Downloaded
  // documents and files never become follow-up network requests.
  if(!text.includes(':')){
    const decoded=fromBase64(text);
    if(isLink.test(decoded))text=decoded;
  }
  const lines=split(text);
  if(!isLink.test(lines[0]||''))return [{text}];
  const links=new Map(),inline=[];
  for(const line of lines){
    const parsed=source(line);
    if(parsed.url)links.set(parsed.url,parsed);
    else inline.push(parsed.text);
    if(links.size>20)throw Error('每次最多添加20个订阅地址');
  }
  if(links.size && inline.length)throw Error('请将订阅地址和节点列表分开导入');
  if(links.size)return [...links.values()];
  return [{text:inline.join('\n')}];
}

async function loadSource(entry,fetchImpl,normalize){
  let text=entry.text;
  if(entry.url){
    const bytes=await fetchLimited(entry.url,limit,fetchImpl,{headers,allowHttp:true});
    text=bodyText(bytes);
  }
  if(!text||Buffer.byteLength(text)>limit)throw Error('配置为空或超过12MB');
  if(/^\s*</.test(text))throw Error('服务商返回了网页，请使用订阅链接并检查订阅是否过期');
  const data=await normalize(text);
  if(!data?.body||Buffer.byteLength(data.body)>limit)throw Error('无法读取配置，请检查订阅内容或重新构建代理核心');
  return {type:entry.url?'url':'inline',url:entry.url,name:entry.name||data.format,
    body:data.body,format:data.format,nodeCount:data.nodeCount||0,
    skipped:data.skipped||0};
}

module.exports={parseSources,loadSource,bodyText,limit,headers};
