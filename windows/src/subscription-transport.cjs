'use strict';
const {Readable}=require('node:stream');
const {headers}=require('./subscription.cjs');

// Electron session.fetch rejects a manual redirect before exposing Location.
// Forward one hop at a time through the shared redirect/size checks instead.
function subscriptionTransport(session,net=require('electron').net){
  session.setUserAgent(headers['User-Agent']);
  return (url,options)=>new Promise((resolve,reject)=>{
    const request=net.request({url,session,method:'GET',redirect:'manual',useSessionCookies:false,credentials:'omit'});
    for(const [key,value] of Object.entries(options.headers))request.setHeader(key,value);
    request.setHeader('Cache-Control','no-cache');
    const signal=options.signal;
    let stream;
    function abort(){
      reject(Error('订阅下载已取消'));
      stream?.destroy(Error('订阅下载已取消'));
      request.abort();
    }
    request.once('error',reject);
    request.once('login',(_info,respond)=>respond());
    request.once('close',()=>signal.removeEventListener('abort',abort));
    request.once('redirect',(status,_method,location)=>{
      resolve({status,headers:{get:key=>key==='location'?location:null}});
      request.abort();
    });
    request.once('response',response=>{
      try{
        stream=response;
        const status=response.statusCode;
        // Chromium handles decompression. Count the resulting bytes, not the
        // Content-Length of the compressed response, and ignore filename headers.
        resolve({status,url,ok:status>=200&&status<300,body:Readable.toWeb(response)});
      }catch(error){reject(error);request.abort();}
    });
    if(signal.aborted)return abort();
    signal.addEventListener('abort',abort,{once:true});
    request.end();
  });
}
module.exports={subscriptionTransport};
