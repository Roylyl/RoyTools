'use strict';
// Standalone transport regression. Localhost only, no installed app, no real profile.
const {app,session}=require('electron');
const http=require('node:http');
const {once}=require('node:events');
const {gzipSync}=require('node:zlib');
const assert=require('node:assert/strict');
const path=require('node:path');
const {loadSource}=require('../src/subscription.cjs');
const {subscriptionTransport}=require('../src/subscription-transport.cjs');

const userData=path.resolve(__dirname,'../build/subscription-test/chromium');
require('node:fs').mkdirSync(userData,{recursive:true});
app.setPath('userData',userData);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('no-proxy-server');
async function run(){
  const hits=[];
  const server=http.createServer((req,res)=>{
    hits.push({path:req.url,ua:req.headers['user-agent'],cookies:req.headers.cookie});
    if(req.url==='/short')return res.writeHead(302,{Location:'/yaml?token=abc%2B123&clash=1','Set-Cookie':'a=b'}).end();
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Encoding':'gzip'});
    res.end(gzipSync(Buffer.from('\ufeffrules: ["MATCH,DIRECT"]')));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const s=session.fromPartition('roytools-subscriptions');
    const transport=subscriptionTransport(s);
    const entry={url:'http://127.0.0.1:'+server.address().port+'/short'};
    const result=await loadSource(entry,transport,async text=>({body:text,format:'Clash YAML'}));
    assert.equal(result.body,'rules: ["MATCH,DIRECT"]');
    assert.equal(result.url,entry.url);
    assert.deepEqual(hits.map(h=>h.path),['/short','/yaml?token=abc%2B123&clash=1']);
    assert.ok(hits.every(h=>/clash/i.test(h.ua)&&!h.cookies));
    console.log('Electron loopback: redirect, UA, cookies, gzip and UTF-8 BOM OK');
  }finally{server.close();}
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
