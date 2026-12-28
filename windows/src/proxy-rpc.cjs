const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const path=require('node:path');
const executable=path.resolve(__dirname,'../runtime/RoyTools-Core.exe');

class ProxyCore {
  constructor(home,onExit,program=executable){
    if(!fs.existsSync(program))throw Error('未找到RoyTools代理核心，请先构建核心或修复代理服务');
    this.pending=new Map();this.serial=0;
    const child=this.child=spawn(program,['core',home],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    this.closed=new Promise(resolve=>{
      child.once('close',()=>{this.dead=true;for(const item of this.pending.values())item.reject(Error('RoyTools代理核心已退出'));this.pending.clear();onExit?.();resolve();});
    });
    child.on('error',()=>{});
    child.stdin.on('error',()=>{});
    createInterface({input:child.stdout}).on('line',line=>{
      let msg;try{msg=JSON.parse(line);}catch{return;}
      const task=this.pending.get(msg.id);if(!task)return;
      this.pending.delete(msg.id);
      if(msg.error)task.reject(Object.assign(Error(msg.error),{code:msg.code}));else task.resolve(msg.value);
    });
  }
  call(op,data={},ms=45000){
    if(this.dead) return Promise.reject(Error('代理核心已退出'));
    const id=++this.serial;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Object.assign(Error('代理操作超时'),{code:'TIMEOUT'}));},ms);
      this.pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
      this.child.stdin.write(JSON.stringify({id,op,...data})+'\n',err=>{
        if(err){const t=this.pending.get(id);this.pending.delete(id);t?.reject(Error('核心通信中断'));}
      });
    });
  }
  async dispose(){
    if(!this.dead){
      this.child.stdin.end();
      const timer=setTimeout(()=>this.child.kill(),12000);
      try{await this.closed;}finally{clearTimeout(timer);}
    }
  }
}
module.exports={ProxyCore,executable};
