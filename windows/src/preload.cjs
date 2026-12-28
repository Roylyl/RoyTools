const {contextBridge,ipcRenderer}=require('electron');
const call=(channel,...args)=>ipcRenderer.invoke('roy:'+channel,...args);
contextBridge.exposeInMainWorld('roytools',{
  music:(action,payload)=>call('music',action,payload),
  ready:settings=>call('ready',settings),
  network:()=>call('network'),
  notice:text=>call('notice',text),
  onCommand:fn=>ipcRenderer.on('roy:command',(_event,data)=>fn(data)),
  media:state=>call('media',state),
  mediaCover:(id,png)=>call('mediaCover',id,png),
  session:queue=>call('session',queue),
  log:(module,text)=>call('log',module,text)
});
