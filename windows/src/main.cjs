const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, protocol, session, shell, Tray } = require('electron');
const {createMusic} = require('./music.cjs');
const {createProxy} = require('./proxy.cjs');
const {musicNetwork} = require('./music-network.cjs');
const {createDesktop, checkRelease, repository} = require('./desktop.cjs');
const {SystemMedia} = require('./system-media.cjs');

app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');
protocol.registerSchemesAsPrivileged([
  {scheme:'royapp', privileges:{standard:true, secure:true, supportFetchAPI:true}},
  {scheme:'roy-media', privileges:{standard:true, secure:true, stream:true, supportFetchAPI:true, corsEnabled:true}}
]);
const root = path.resolve(__dirname, '../..');
const home = 'royapp://ui/index.html';
const silent = process.argv.includes('--proxy-at-login');
let win, tray, music, proxy, nativeMedia, diagnostics, quitting = false, shuttingDown, uiReady = false;
let media = {}, lastTrayKey, lastIcon;
const pendingCommands = [];
let shareProcess;

function colors() {
  return nativeTheme.shouldUseDarkColors ? {color:'#1d212b',symbolColor:'#eceef3'} : {color:'#f5f6f8',symbolColor:'#25272c'};
}
function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send('roy:' + channel, data);
}
function showWindow() {
  if (!win || win.isDestroyed()) return;
  win.setSkipTaskbar(false);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function command(action) {
  if (!uiReady) pendingCommands.push(action);
  else send('command', action);
}
function loginSettings() {
  const args = [...(app.isPackaged ? [] : [app.getAppPath()]), '--proxy-at-login'];
  return {name:'RoyToolsProxy',path:process.execPath,args};
}
function loginEnabled() {
  const options=loginSettings();
  const clean=value=>value.replace(/^"|"$/g,'').toLowerCase();
  return app.getLoginItemSettings(options).launchItems.some(item=>
    item.name===options.name && item.scope==='user' && item.enabled &&
    clean(item.path)===clean(options.path) &&
    (app.isPackaged || item.args.some(arg=>clean(arg)===clean(app.getAppPath()))));
}
function trusted(channel, fn) {
  ipcMain.handle('roy:' + channel, (event,...args) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url.split('#')[0] !== home) throw Error('请求来源无效');
    return fn(...args);
  });
}
function refreshTray() {
  if (!tray || !proxy) return;
  const s = proxy.state();
  const icon = s.activeTakeover || 'off';
  const key = [icon,s.status,s.recoveryPending,!!s.profileId,!!media.id,!!media.playing,!!media.preparing].join('/');
  if (lastTrayKey === key) return;
  lastTrayKey = key;
  if (lastIcon !== icon) {
    const image = trayIcon(icon);
    tray.setImage(image.resize({width:32,height:32}));
    if (win && !win.isDestroyed()) win.setIcon(image);
    lastIcon = icon;
  }
  const label=s.recoveryPending?'网络恢复待完成':s.status==='error'?'代理出错':icon==='tun'?'TUN':icon==='system'?'系统代理':'未连接';
  tray.setToolTip('RoyTools · ' + label);
  const menu = Menu.buildFromTemplate([
    {label:s.connected?'关闭代理':'启动代理',enabled:!['stopping','starting'].includes(s.status),click:()=>{
      if(!s.profileId&&!s.connected){showWindow();command('proxy');return;}
      proxy.invoke(s.connected?'stop':'start').catch(error=>{diagnostics.log('proxy',error.message);showWindow();command('proxy');});
    }},
    {label:media.preparing?'取消准备播放':media.playing?'暂停':'播放',click:()=>{
      if(!media.id)showWindow();
      command('togglePlayback');
    }},
    {label:'打开收藏歌单',click:()=>{showWindow();command('favorites');}},
    {type:'separator'}, {label:'显示RoyTools',click:showWindow},
    {label:'退出RoyTools',click:()=>app.quit()}
  ]);
  tray.setContextMenu(menu);
}
function trayIcon(mode) {
  if (mode==='off') return nativeImage.createFromPath(path.join(root,'RoyTools-icon.png'));
  return nativeImage.createFromPath(path.join(__dirname,'assets','tray-'+mode+'.png'));
}
function mediaMetadata() {
  return {title:media.title,artist:media.artist,album:media.album,playing:media.playing,preparing:media.preparing,
    canPlayPrevious:media.canPlayPrevious,canPlayNext:media.canPlayNext,
    durationMs:(media.duration||0)*1000,positionMs:(media.position||0)*1000,canSeek:media.duration>0};
}
function setMedia(next) {
  const previous = media;
  media = next && typeof next.id === 'string' ? next : {};
  refreshTray();
  if (!media.id) { nativeMedia?.clear(); return; }
  const changed = media.id !== previous.id;
  if (changed || media.playing !== previous.playing || media.preparing !== previous.preparing ||
      media.duration !== previous.duration || media.canPlayPrevious !== previous.canPlayPrevious ||
      media.canPlayNext !== previous.canPlayNext) nativeMedia?.update(mediaMetadata(),changed);
  else nativeMedia?.position((media.position||0)*1000);
}
function setMediaCover(id,png) {
  if (id!==media.id || !png?.byteLength || png.byteLength>1024*1024) return;
  const bytes=Buffer.from(png);
  if (bytes.length<24 || !bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
      bytes.readUInt32BE(16)>300 || bytes.readUInt32BE(20)>300) return;
  nativeMedia?.update({...mediaMetadata(),artwork:bytes},true);
}
async function desktop(action, value) {
  switch (action) {
    case 'ready': uiReady=true; for (const entry of pendingCommands.splice(0)) command(entry); return;
    case 'version': return app.getVersion();
    case 'theme': if (['system','light','dark'].includes(value)) nativeTheme.themeSource=value; return;
    case 'login': return loginEnabled();
    case 'setLogin': {
      const options = loginSettings();
      app.setLoginItemSettings({...options,openAtLogin:!!value});
      const enabled = loginEnabled();
      if (enabled!==!!value) throw Error('系统未允许更改登录启动项');
      return enabled;
    }
    case 'copy': clipboard.writeText(String(value)); return;
    case 'shareTrack': {
      if (shareProcess) return;
      const url = await music.invoke('share', {id:value});
      if (shareProcess) return;
      const owner = win.getNativeWindowHandle().readBigUInt64LE().toString();
      return new Promise((resolve, reject) => {
        shareProcess = execFile(path.resolve(__dirname, '../build/native/RoyTools.Share.exe'), [owner, url], {windowsHide:true}, (error, _stdout, stderr) => {
          shareProcess = null;
          if (error && !error.killed) {
            diagnostics.log('music', 'Windows系统分享失败 '+(stderr.trim() || error.message));
            reject(Error('无法打开Windows系统分享面板，请重试'));
          } else resolve();
        });
      });
    }
    case 'readLogs': return diagnostics.snapshot(value.module, value.revision);
    case 'exportLogs': {
      const data=diagnostics.read(value);
      const result=await dialog.showSaveDialog(win,{defaultPath:'RoyTools-'+value+'-'+new Date().toISOString().slice(0,10)+'.txt',filters:[{name:'文本文件',extensions:['txt']}]});
      if (!result.canceled) await fs.promises.writeFile(result.filePath,data);
      return !result.canceled;
    }
    case 'clearLogs': {
      const result=await dialog.showMessageBox(win,{type:'warning',buttons:['取消','清空'],defaultId:0,cancelId:0,message:'清空所有运行日志？',detail:'将清除音乐、代理和应用日志。'});
      if (result.response===1) diagnostics.clear();
      return result.response===1;
    }
    case 'release': return checkRelease(app.getVersion(), (...args)=>session.defaultSession.fetch(...args));
    case 'openRelease': return shell.openExternal(typeof value==='string' && /^v?\d+\.\d+\.\d+$/i.test(value) ? repository+'/releases/tag/'+value : repository+'/releases');
    case 'openProject': return shell.openExternal(repository);
    case 'openMusicSource': return shell.openExternal(await music.invoke('externalSource',{id:value}));
    case 'componentSources': return shell.openExternal(repository+'/blob/main/THIRD_PARTY.md');
    case 'licenses': {
      const files=value==='project' ? ['LICENSE'] : value==='third-party' ? ['windows/NOTICE.md','NOTICE'] : null;
      if (!files) throw Error('无法识别许可文件');
      return (await Promise.all(files.map(name=>fs.promises.readFile(path.join(root,name),'utf8')))).join('\n\n');
    }
    default: throw Error('未知的桌面操作');
  }
}
async function proxyAction(action, payload={}) {
  if (action==='state') return proxy.state();
  if (action==='importFile' || action==='replaceFile') {
    const picked=await dialog.showOpenDialog(win,{title:'选择代理配置',properties:['openFile'],filters:[{name:'Mihomo配置',extensions:['yaml','yml']}]});
    if (picked.canceled) return proxy.state();
    if (action==='replaceFile') return proxy.invoke('editProfile',{id:payload.id,path:picked.filePaths[0]});
    return proxy.invoke('importFile',{path:picked.filePaths[0]});
  }
  if (action==='editProfile') payload={id:payload.id,name:payload.name,url:payload.url};
  return proxy.invoke(action,payload);
}
function installPages() {
  const kinds={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png'};
  protocol.handle('royapp',async request=>{
    const url=new URL(request.url), name=url.pathname.slice(1), type=kinds[path.extname(name)];
    if (url.hostname!=='ui' || !/^[\w.-]+$/.test(name) || !type) return new Response(null,{status:404});
    try {
      let data=await fs.promises.readFile(path.join(__dirname,'ui',name));
      if (name==='index.html') data=data.toString('utf8').replace('<!--MUSIC-->',await fs.promises.readFile(path.join(__dirname,'ui/music.html'),'utf8'));
      return new Response(data,{headers:{'Content-Type':type+(type.startsWith('text/')?'; charset=utf-8':'')}});
    } catch { return new Response(null,{status:404}); }
  });
  protocol.handle('roy-media', async request=>{
    const result=await music.handle(request);
    const headers=new Headers(result.headers);
    headers.set('Access-Control-Allow-Origin','royapp://ui');
    return new Response(result.body,{status:result.status,headers});
  });
}
async function start() {
  app.setAppUserModelId('io.github.roylyl.roytools');
  Menu.setApplicationMenu(null);
  const userData=app.getPath('userData');
  diagnostics=createDesktop(userData);
  const log=(module,message)=>diagnostics.log(module,message);
  proxy=createProxy({userData,fetchImpl:(url,options)=>session.defaultSession.fetch(url,options),
    log:(...args)=>log('proxy',args.at(-1)),onChange:s=>{send('proxy',s);refreshTray();}});
  music=createMusic({userData,log:(...args)=>log('music',args.at(-1)),onChange:s=>send('music',s),
    fetchImpl:musicNetwork(session.fromPartition('roytools-music-network'),()=>proxy.musicProxy())});
  installPages();
  const bridge=path.resolve(__dirname,'../build/native/RoyTools.Media.exe');
  if (fs.existsSync(bridge)) nativeMedia=new SystemMedia(bridge, msg=>{
    if (msg.command==='seek') command({action:'seek',position:msg.ms/1000});
    else if (msg.command==='media') command(({1:'play',2:'pause',4:'next',5:'previous'})[msg.index]);
  }, reason=>log('music',reason));
  else log('music','未构建Windows媒体控件，请运行npm start');
  const loginStart = silent && await desktop('login');
  win=new BrowserWindow({width:1080,height:760,minWidth:680,minHeight:460,show:false,skipTaskbar:loginStart,
    title:'RoyTools',icon:path.join(root,'RoyTools-icon.png'),backgroundColor:colors().color,titleBarStyle:'hidden',titleBarOverlay:{...colors(),height:40},
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',event=>event.preventDefault());
  win.webContents.on('render-process-gone',()=>{uiReady=false;setMedia({});if(!quitting)win.reload();});
  win.on('close',event=>{if(!quitting){event.preventDefault();win.hide();win.setSkipTaskbar(true);}});
  nativeTheme.on('updated',()=>{if (!win.isDestroyed()) win.setTitleBarOverlay(colors());});
  trusted('music',(action,payload)=>music.invoke(action,payload));
  trusted('proxy',proxyAction);trusted('desktop',desktop);trusted('media',setMedia);trusted('mediaCover',setMediaCover);
  trusted('log',(module,text)=>log(module,text));
  tray=new Tray(trayIcon('off').resize({width:32,height:32}));refreshTray();
  tray.on('click',()=>tray.popUpContextMenu());
  win.once('ready-to-show',()=>{if(!loginStart)showWindow();});
  await win.loadURL(home);
  log('app',loginStart?'以登录项启动':'应用启动');
  if(loginStart && proxy.state().profileId) proxy.invoke('start').catch(error=>log('proxy',error.message));
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',(_event,argv)=>{if(!argv.includes('--proxy-at-login'))showWindow();});
  app.whenReady().then(start).catch(error=>{console.error(error);dialog.showErrorBox('RoyTools启动失败',error.message);app.exit(1);});
  app.on('before-quit',event=>{
    if(quitting || !proxy) return;
    event.preventDefault();
    if(shuttingDown) return;
    shuttingDown=(async()=>{
      try {
        await proxy.stop();
        if (uiReady && !win.isDestroyed()) await win.webContents.executeJavaScript('window.dispatchEvent(new Event("pagehide"))').catch(()=>{});
        await music?.close();
        nativeMedia?.close();
        shareProcess?.kill();
        diagnostics.log('app','从托盘退出');
        tray?.destroy();
        quitting=true;app.quit();
      } catch(error) {
        diagnostics.log('app','退出失败 '+error.message);
        showWindow();dialog.showErrorBox('退出未完成',error.message);
      } finally {shuttingDown=null;}
    })();
  });
}
