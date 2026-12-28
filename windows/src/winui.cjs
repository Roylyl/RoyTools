'use strict';
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const {atomicWrite} = require('./catalog.cjs');

function networkRate(bytes) {
  if (!Number.isFinite(bytes)||bytes<0)return '—';
  if(bytes>=1024**3)return (bytes/1024**3).toFixed(2)+'GB/s';
  if(bytes>=1024**2)return (bytes/1024**2).toFixed(2)+'MB/s';
  if(bytes>=1024||bytes===0)return (bytes/1024).toFixed(1)+'KB/s';
  return Math.floor(bytes)+'B/s';
}

// Persist navigable destinations only. Transient dialogs and credentials are never stored.
function restorePage(route, catalog, proxy, media) {
  if (typeof route !== 'string' || !route || route.length > 4096) return 'music';
  if (/^(?:music(?:\/(?:tracks|albums|playlists|favorites|settings|downloads|downloaded|cache))?|proxy(?:\/(?:profiles|nodes|lan))?|settings(?:\/logs)?|about(?:\/(?:logs|update|licenses(?:\/(?:project|third-party))?))?)$/.test(route)) return route;
  if (route === 'music/now') return media?.id ? route : 'music';
  const child = /^(music\/(?:album|artist|playlist)|proxy\/nodes)\/([^/]+)$/.exec(route);
  if (!child) return 'music';
  let id;
  try { id=decodeURIComponent(child[2]); } catch { return 'music'; }
  switch (child[1]) {
    case 'music/album': return catalog?.albums.some(a=>a.trackIds.includes(id)) ? route : 'music/albums';
    case 'music/artist': return catalog?.tracks.some(t=>t.artist.includes(id)||t.albumArtist===id) ? route : 'music/tracks';
    case 'music/playlist': return catalog?.playlists.some(p=>p.id===id) ? route : 'music/playlists';
    case 'proxy/nodes': return proxy?.groups.some(g=>g.name===id) ? route : 'proxy/nodes';
  }
}
function preferences(folder) {
  const file=path.join(folder,'window.json');
  let saved={}, writing=Promise.resolve();
  try {
    const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
    if(parsed && typeof parsed==='object') saved=parsed;
  } catch { /* First launch or an invalid preference file. */ }
  return {
    read(legacy={}) {
      const theme=saved.theme??legacy.theme;
      const prefs={route:saved.route,theme:['light','dark'].includes(theme)?theme:'system',keepAwake:(saved.keepAwake??legacy.keepAwake)!==false};
      if (saved.musicRoute?.startsWith?.('music/')) prefs.musicRoute=saved.musicRoute;
      return prefs;
    },
    write(value) {
      const data={route:value.route,theme:value.theme,keepAwake:value.keepAwake,musicRoute:value.musicRoute};
      saved=data;
      writing=writing.catch(()=>{}).then(()=>atomicWrite(file,JSON.stringify(data)));
      return writing;
    },
    flush:()=>writing
  };
}

// The visible WinUI window is a child of this process. Only its inherited
// streams carry requests. No localhost server, externally accessible pipe or WebView.
function createWindow({invoke, log, onExit}) {
  const executable=path.resolve(__dirname,'../build/native/WinUI/RoyTools.UI.exe');
  // This is a GUI executable. Do not pass SW_HIDE to its first ShowWindow.
  const child=spawn(executable,['--hosted'],{stdio:['pipe','pipe','pipe']});
  let closed=false, ready=false, queuedShow=false, queuedNavigation;
  const write=message=>{
    if (!closed && child.stdin.writable) child.stdin.write(JSON.stringify(message)+'\n');
  };
  function send(event,data) {
    if (ready) write({event,data});
    else if (event==='show') queuedShow=true;
    else if (event==='navigate') queuedNavigation={event,data};
  }
  child.stdin.on('error',()=>{});
  child.on('error',()=>log('WinUI窗口无法启动，请检查安装文件'));
  child.stderr.on('data',data=>log(data.toString('utf8').slice(0,500)));
  child.once('close',code=>{ if(!closed){closed=true;onExit(code);} });
  const lines=createInterface({input:child.stdout});
  lines.on('line',async line=>{
    let msg;
    try { msg=JSON.parse(line); } catch {return;}
    if(!Number.isSafeInteger(msg?.id))return;
    const {id,channel,action,payload}=msg;
    try {
      const value=await invoke(channel,action,payload);
      write({id,value:value??null});
      if(channel==='window'&&action==='init'){
        ready=true;
        if(queuedNavigation)write(queuedNavigation);
        if(queuedShow)write({event:'show'});
        queuedNavigation=undefined;
        queuedShow=false;
      }
    } catch(error) { write({id,error:error.message || '操作失败'}); }
  });
  return {send,close(){if(closed)return; closed=true;child.stdin.end();}};
}
module.exports={createWindow,preferences,restorePage,networkRate};
