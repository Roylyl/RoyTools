'use strict';
(() => {
  const APP_VERSION='20261228-android-1', SHELL_VERSION='roylyl-music-shell-20261228-1';
  const ROOT = 'https://raw.githubusercontent.com/Roylyl/Music/main/';
  const $ = id => document.getElementById(id);
  const musicSelectTitles={artist:'歌手','sort-primary':'第一顺序','sort-secondary':'第二顺序','sort-direction':'方向'};
  const musicSelectButtons=new Map();
  let nativePlayerEnabled=false;
  function nativeCall(method,...args) {
    try { const bridge=window.RoyToolsMusicBridge;if(typeof bridge?.[method]!=='function')return false;bridge[method](...args);return true; }
    catch { return false; }
  }
  function showSystemMessage(message) { return nativeCall('showToast',String(message)); }
  async function copyText(text) {
    if(nativeCall('copy',text))return;
    return navigator.clipboard.writeText(text);
  }
  function applyTheme(mode) {
    const effective=mode==='dark'?'dark':'light';
    document.documentElement.dataset.theme=effective;
    $('theme-color').content=effective==='light'?'#f2f2f7':'#121214';
  }
  try { applyTheme(window.RoyToolsMusicBridge?.getTheme()); } catch { applyTheme('light'); }
  document.documentElement.classList.toggle('native-embedded',!!window.RoyToolsMusicBridge);
  $('close-settings').onclick=()=>nativeHandleBack();
  const audio = $('audio');
  const AUDIO_CACHE = 'roylyl-music-audio-v2';
  const COVER_CACHE = 'roylyl-music-covers-v1';
  const nativeCoverFiles = !!window.RoyToolsMusicBridge;
  const LYRIC_CACHE = 'roylyl-music-lyrics-v1';
  const audioCacheStatus = $('audio-cache-status'), coverCacheStatus = $('cover-cache-status'), lyricCacheStatus = $('lyric-cache-status');
  const legacyBudgets={268435456:256000000,536870912:512000000,1073741824:1000000000,2147483648:2000000000};
  const validBudgets=[-1,0,256000000,512000000,1000000000,2000000000,4000000000,8000000000];
  let sessionPreload=true,sessionBudget=-1,preloadPreferenceRevision=0;
  let saveWhileListening=true,cacheBytes=null;
  try { sessionPreload=localStorage.getItem('roylyl-music-preload')!=='false'; } catch {}
  try { saveWhileListening=localStorage.getItem('roylyl-music-save-listening')!=='false'; } catch {}
  const audioBudget=()=>{try{const raw=localStorage.getItem('roylyl-music-audio-budget');const n=raw===null?-1:Number(raw),value=legacyBudgets[n]??n;return validBudgets.includes(value)?value:-1;}catch{return sessionBudget;}};
  const preloadAllowed=()=>sessionPreload;
  $('audio-budget').value=String(audioBudget());$('preload-next').checked=preloadAllowed();
  const formatBytes=bytes=>bytes>=1e9?(bytes/1e9).toFixed(1)+'GB':bytes>0?(bytes/1e6).toFixed(1)+'MB':'0MB';
  function workerMessage(data,timeout=3000){const worker=navigator.serviceWorker?.controller;if(!worker)return Promise.resolve(null);return new Promise(resolve=>{const channel=new MessageChannel();const finish=value=>{clearTimeout(timer);channel.port1.close();resolve(value);};const timer=setTimeout(()=>finish(null),timeout);channel.port1.onmessage=e=>finish(e.data);try{worker.postMessage(data,[channel.port2]);}catch{finish(null);}});}
  function reportShellVersion(){navigator.serviceWorker?.controller?.postMessage({type:'SHELL_CLIENT',shell:SHELL_VERSION});}
  function sendAudioConfig(){return workerMessage({type:'AUDIO_CONFIG',budget:audioBudget(),preload:preloadAllowed(),saveWhileListening,
    current:current?audioSource(current):'',playing:!!current&&!audio.paused&&!audio.ended});}
  $('audio-budget').onchange=async()=>{sessionBudget=Number($('audio-budget').value);try{localStorage.setItem('roylyl-music-audio-budget',String(sessionBudget));}catch{}if(!audioBudget()){cancelPreload();releasePrepared();}await syncPreloadPreference();updateCacheStatus();};
  async function syncPreloadPreference() {
    const revision=++preloadPreferenceRevision;
    if(!preloadAllowed()) {
      cancelPreload();releasePrepared();
      lyricPreloadController?.abort();lyricPreloadController=null;
    }
    await sendAudioConfig();
    if(current&&audioBudget())cacheAudio(audioSource(current));
    if(revision!==preloadPreferenceRevision||!preloadAllowed()||!current||audio.paused)return;
    preloadNext();preloadNextLyrics(current);
  }
  $('preload-next').onchange=()=>{
    sessionPreload=$('preload-next').checked;
    try{localStorage.setItem('roylyl-music-preload',String(sessionPreload));}catch{}
    return syncPreloadPreference();
  };
  let audioCacheGeneration = 0, coverCacheGeneration = 0, preloadController = null, localAudioUrl = null, persistenceRequested = false;
  let allCacheBusy=false;
  let downloadedSources=new Set(),downloadsLoadState='idle',downloadsRequest=0,downloadsRefreshTimer=null;
  const downloadDeletes=new Set();
  let downloadBatch=null,downloadSession=null,downloadBatchPort=null,downloadBatchWorker=null,downloadBatchTimer=null;
  let downloadItems=[],downloadItemSequence=0,downloadPaused=false,downloadConcurrency=3,clearDownloadResults=false;
  const downloadBatchTitles=new Map(),downloadResults=new Map(),downloadRecent=new Map();
  const downloadKindLabels={audio:'歌曲',lyrics:'歌词',covers:'专辑封面',mixed:'全部项目'};
  try{const saved=Number(localStorage.getItem('roylyl-music-download-concurrency'));if(Number.isInteger(saved)&&saved>=1&&saved<=5)downloadConcurrency=saved;}catch{}
  const downloadItemKey=item=>item.kind+'\n'+item.source;
  const downloadWireItems=items=>items.map(({id,kind,source})=>({id,kind,source}));
  const downloadGroupKind=kinds=>kinds.every(kind=>kind===kinds[0])?kinds[0]:'mixed';
  function formatDownloadRate(speed) {
    if(!Number.isFinite(speed)||speed<=0)return '—';
    if(speed<1)return '<1B/s';
    if(speed<1000)return speed.toFixed(0)+'B/s';
    if(speed<1e6)return (speed/1000).toFixed(1)+'KB/s';
    return (speed/1e6).toFixed(2)+'MB/s';
  }
  function downloadBatchState() {
    if(!downloadBatch)return {active:false,id:'',kind:'audio',scope:'',total:0,processed:0,downloaded:0,cached:0,failed:0,skipped:0,status:'idle',reason:'',downloadedBytes:0,totalBytes:0,totalBytesKnown:false,currentBytes:0,currentTotalBytes:0,currentTotalBytesKnown:false};
    const {cancelRequested,...state}=downloadBatch;return {...state,paused:downloadPaused};
  }
  function closeDownloadBatchPort() {
    clearTimeout(downloadBatchTimer);downloadBatchTimer=null;
    if(downloadBatchPort){downloadBatchPort.close();downloadBatchPort=null;}
    downloadBatchWorker=null;
  }
  function notifyDownloadBatch() {
    notifyNativeSettings(true);
    if(view==='activeDownloads')scheduleActiveDownloadRender();
  }
  function finishDownloadBatch(status,reason='',remaining=[]) {
    if(!downloadBatch)return;
    closeDownloadBatchPort();
    const wasPaused=downloadPaused;
    downloadSession=null;
    downloadBatch.active=false;downloadBatch.status=status;downloadBatch.reason=reason;
    downloadItems=[];downloadPaused=false;downloadBatchTitles.clear();
    const {kind,downloaded,cached,failed,skipped}=downloadBatch;
    const unit=kind==='audio'?'首':kind==='lyrics'?'份':kind==='covers'?'张':'项';
    const summary=`新增${downloaded}${unit} · 已缓存${cached}${unit} · 失败${failed}${unit} · 跳过${skipped}${unit}`;
    if(clearDownloadResults){downloadResults.clear();downloadRecent.clear();downloadBatch=null;clearDownloadResults=false;}
    else {
      const result=status==='completed'?summary:reason||'已取消下载';
      downloadResults.set(kind,result);
      if(status==='completed'){if(!remaining.length)showSystemMessage('下载结束：'+summary);}
      else if(status==='cancelled')showSystemMessage('下载已取消，已完成的文件会保留');
      else if(reason)showSystemMessage(reason);
    }
    // The last item can finish before the worker receives a newly added selection.
    if(remaining.length)startDownloadBatch(remaining,wasPaused,false);
    else notifyDownloadBatch();
    updateCacheStatus();
    if(view==='downloads')refreshDownloadedTracks();
  }
  function watchDownloadBatch() {
    clearTimeout(downloadBatchTimer);
    downloadBatchTimer=setTimeout(()=>{
      if(!downloadBatch?.active)return;
      try{downloadBatchWorker?.postMessage({type:'CANCEL_AUDIO_BATCH',id:downloadBatch.id});}catch{}
      finishDownloadBatch('error','下载连接已中断，请重试；已完成的文件会保留');
    },45000);
  }
  function cancelDownloadBatch() {
    if(!downloadBatch?.active||downloadBatch.cancelRequested)return;
    downloadBatch.cancelRequested=true;downloadBatch.status='cancelling';notifyDownloadBatch();
    if(!downloadBatchWorker){finishDownloadBatch('cancelled');return;}
    if(downloadSession?.ready)sendDownloadCancellation();
  }
  function sendDownloadCancellation() {
    try{downloadBatchWorker.postMessage({type:'CANCEL_AUDIO_BATCH',id:downloadBatch.id});watchDownloadBatch();}
    catch{finishDownloadBatch('cancelled');}
  }
  function flushDownloadOperations(batch,session) {
    if(!session.ready||!downloadBatchWorker||batch.cancelRequested)return;
    for(const operation of session.operations.splice(0)){
      downloadBatchWorker.postMessage({...operation,id:batch.id});
    }
  }
  function downloadCommand(command,value) {
    if(!downloadBatch?.active||downloadBatch.cancelRequested)return;
    downloadSession.operations.push({type:'MUSIC_QUEUE_COMMAND',command,value});
    try{flushDownloadOperations(downloadBatch,downloadSession);}
    catch{showSystemMessage('无法更新下载队列，请重试');}
  }
  function changeDownloadConcurrency(value) {
    const limit=Number(value);
    if(!Number.isInteger(limit)||limit<1||limit>5)return;
    downloadConcurrency=limit;
    try{localStorage.setItem('roylyl-music-download-concurrency',String(limit));}catch{}
    downloadCommand('limit',limit);
  }
  function toggleDownloadPause() {
    if(!downloadBatch?.active||downloadBatch.cancelRequested||!downloadItems.length)return;
    downloadPaused=!downloadPaused;
    downloadCommand('pause',downloadPaused);notifyDownloadBatch();
  }
  function clearDownloadQueue() {
    if(!downloadItems.length&&!downloadResults.size&&!downloadRecent.size)return;
    if(!confirm('清空所有下载\n会取消正在下载和排队的项目。已下载的文件会保留。'))return;
    if(downloadBatch?.active){clearDownloadResults=true;cancelDownloadBatch();}
    else{downloadResults.clear();downloadRecent.clear();downloadBatch=null;notifyDownloadBatch();}
  }
  function showDownloadQueue() {
    if(!nativeCall('showMusicDownload'))openMusicPage('activeDownloads');
  }
  function downloadAll(list,scope,kind='audio') {
    if(allCacheBusy){showSystemMessage('正在清理下载与缓存，请稍后再试');return;}
    if(downloadBatch?.cancelRequested&&downloadBatch.active){showSystemMessage('正在取消下载，请稍后再试');return;}
    if(!nativeCatalogReady){showSystemMessage('音乐库尚未加载完成，请稍后再试');return;}
    if(!('caches' in window)||!navigator.serviceWorker?.controller){showSystemMessage('离线缓存尚未就绪，请稍后再试');return;}
    const items=[];let skipped=0,duplicates=0;
    const chosenKinds=kind==='mixed'?['audio','lyrics','covers']:[kind],seen=new Set(),queued=new Set(downloadItems.map(downloadItemKey));
    for(const track of list||[])for(const resource of chosenKinds){
      if(!track?.src||resource==='covers'&&!track.cover){skipped++;continue;}
      const source=resource==='lyrics'?lyricResource(track).url:resource==='covers'?coverSource(track.cover):audioSource(track);
      if(!source){skipped++;continue;}
      const key=resource+'\n'+source;
      if(seen.has(key))continue;
      seen.add(key);
      if(queued.has(key)){duplicates++;continue;}
      const title=resource==='covers'?(track.album||'专辑')+'封面':track.title||downloadKindLabels[resource];
      items.push({kind:resource,source,title});
    }
    if(!items.length){showSystemMessage(duplicates?'所选资源已在下载队列中':'没有可下载的资源');return;}
    const selection={items,skipped,kind,scope:String(scope)};
    if(!downloadBatch?.active)return startDownloadBatch([selection]);
    const session=downloadSession;
    const pending={...selection,revision:++session.nextRevision,items:registerDownloadItems(session,items,true)};
    session.pending.push(pending);
    session.operations.push({type:'APPEND_MUSIC_QUEUE',revision:pending.revision,kind,skipped,items:downloadWireItems(pending.items)});
    downloadBatch.total+=items.length+skipped;
    downloadBatch.processed+=skipped;downloadBatch.skipped+=skipped;
    downloadBatch.kind=downloadGroupKind([downloadBatch.kind,kind]);
    downloadBatch.scope='下载队列';
    notifyDownloadBatch();
    try{flushDownloadOperations(downloadBatch,session);}
    catch{finishDownloadBatch('error','无法更新下载队列，请重试');}
  }
  function registerDownloadItems(session,items,awaiting=false) {
    const registered=items.map(item=>({...item,id:String(downloadItemSequence++),bytes:0,total:0,running:false,speed:0,awaiting}));
    for(const item of registered){
      session.entries.set(item.id,item);
      if(item.kind==='audio')downloadBatchTitles.set(item.source,item.title);
    }
    downloadItems.push(...registered);
    return registered;
  }
  async function startDownloadBatch(selections,paused=false,openQueue=true) {
    const id=typeof crypto.randomUUID==='function'?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
    const kind=downloadGroupKind(selections.map(selection=>selection.kind));
    const skipped=selections.reduce((sum,selection)=>sum+selection.skipped,0);
    const scope=selections.length===1?selections[0].scope:'下载队列';
    const session={entries:new Map(),pending:[],operations:[],nextRevision:0,ready:false,reportedError:0};
    downloadSession=session;downloadPaused=paused;downloadItems=[];
    const items=registerDownloadItems(session,selections.flatMap(selection=>selection.items));
    downloadResults.delete(kind);
    const batch={active:true,id,kind,scope,total:items.length+skipped,processed:skipped,downloaded:0,cached:0,failed:0,skipped,status:'running',reason:'',downloadedBytes:0,totalBytes:0,totalBytesKnown:false,currentBytes:0,currentTotalBytes:0,currentTotalBytesKnown:false,cancelRequested:false};
    downloadBatch=batch;
    notifyDownloadBatch();if(openQueue)showDownloadQueue();
    try {
      const config=await sendAudioConfig();
      if(downloadSession!==session||!batch.active)return;
      if(config?.ok!==true){finishDownloadBatch('error','无法同步缓存设置，请重试');return;}
      const worker=navigator.serviceWorker.controller;
      if(!worker){finishDownloadBatch('error','离线缓存尚未就绪，请稍后再试');return;}
      const channel=new MessageChannel();downloadBatchPort=channel.port1;downloadBatchWorker=worker;
      const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;
      channel.port1.onmessage=event=>{
        const data=event.data;
        if(downloadSession!==session||!batch.active||data?.type!=='AUDIO_BATCH_PROGRESS'||data.id!==id)return;
        watchDownloadBatch();
        const status=String(data.status||'running');
        const revision=count(data.appendRevision);
        const accepted=session.pending.some(selection=>selection.revision<=revision&&selection.revision!==data.appendError?.revision);
        session.pending=session.pending.filter(selection=>selection.revision>revision);
        const pending=status==='running'?session.pending:[];
        const waiting=pending.flatMap(selection=>selection.items);
        const waitingSkips=pending.reduce((sum,selection)=>sum+selection.skipped,0);
        if(Number.isSafeInteger(data.total))batch.total=count(data.total)+waiting.length+waitingSkips;
        batch.processed=count(data.processed)+waitingSkips;
        batch.skipped=count(data.missing)+waitingSkips;
        batch.kind=downloadGroupKind([data.kind||kind,...pending.map(selection=>selection.kind)]);
        for(const field of ['downloaded','cached','failed','downloadedBytes','totalBytes','currentBytes','currentTotalBytes'])batch[field]=count(data[field]);
        batch.totalBytesKnown=!waiting.length&&data.totalBytesKnown===true;
        batch.currentTotalBytesKnown=data.currentTotalBytesKnown===true;
        if(Array.isArray(data.items)){
          downloadItems=data.items.flatMap(update=>{
            const item=session.entries.get(update.id);
            return item?[{...item,awaiting:false,bytes:count(update.bytes),total:count(update.total),running:update.running===true,
              speed:Number.isFinite(update.speed)&&update.speed>0?update.speed:0}]:[];
          }).concat(waiting);
          batch.current=downloadItems.find(item=>item.source===data.current)?.title||'';
          downloadBatchTitles.clear();
          for(const item of downloadItems)if(item.kind==='audio')downloadBatchTitles.set(item.source,item.title);
        }
        const recent=Object.entries(data.recent||{});
        for(const [resource,result] of recent){
          const item=session.entries.get(result?.id);
          if(!item||item.kind!==resource||!Number.isFinite(result.speed)||result.speed<=0)continue;
          const previous=downloadRecent.get(resource);
          if(previous?.batch===id&&previous.id===item.id)continue;
          downloadRecent.delete(resource);
          downloadRecent.set(resource,{batch:id,id:item.id,title:item.title,speed:result.speed});
        }
        if(Array.isArray(data.items)){
          const keep=new Set([...downloadItems.map(item=>item.id),...recent.map(([,result])=>result?.id)]);
          for(const itemId of session.entries.keys())if(!keep.has(itemId))session.entries.delete(itemId);
        }
        if(count(data.appendError?.revision)>session.reportedError){
          session.reportedError=data.appendError.revision;
          showSystemMessage(String(data.appendError.reason||'无法添加下载项目，请重试'));
        }
        if(accepted&&!batch.cancelRequested)showSystemMessage('已加入下载队列');
        if(status==='running'){
          if(!session.ready){
            session.ready=true;
            if(batch.cancelRequested){sendDownloadCancellation();if(downloadSession!==session)return;}
            else try{flushDownloadOperations(batch,session);}
              catch{finishDownloadBatch('error','无法更新下载队列，请重试');return;}
          }
          batch.status=batch.cancelRequested?'cancelling':'running';notifyDownloadBatch();return;
        }
        if(['completed','cancelled','budget','error'].includes(status)){
          const remaining=status==='completed'&&!batch.cancelRequested?session.pending:[];
          finishDownloadBatch(status,String(data.reason||''),remaining);
        }
      };
      channel.port1.onmessageerror=()=>finishDownloadBatch('error','下载状态读取失败，请重试');
      watchDownloadBatch();worker.postMessage({type:'DOWNLOAD_MUSIC_QUEUE',id,kind,
        items:downloadWireItems(items),limit:downloadConcurrency,paused:downloadPaused,skipped},[channel.port2]);
    } catch {if(downloadBatch?.id===id&&downloadBatch.active)finishDownloadBatch('error','无法开始下载，请重试');}
  }
  async function assetCacheStats(cache) {
    const keys=await cache.keys();let count=0,bytes=0;
    for(let start=0;start<keys.length;start+=32){
      const sizes=await Promise.all(keys.slice(start,start+32).map(async key=>{
        const hit=await cache.match(key);
        if(hit?.status!==200)return null;
        const length=Number(hit.headers.get('Content-Length'));
        return length>0&&!hit.headers.has('Content-Encoding')?length:(await hit.blob()).size;
      }));
      for(const size of sizes)if(size!==null){count++;bytes+=size;}
    }
    return {count,bytes};
  }
  async function coverCacheStats() {
    const legacy=await caches.open(COVER_CACHE);
    if(!nativeCoverFiles)return assetCacheStats(legacy);
    const response=await fetch('./__cover_cache__',{cache:'no-store'});
    if(!response.ok)throw Error('封面缓存不可用');
    const entries=await response.json();
    const originals=new Set(entries.map(([path,revision])=>coverAddress(path,revision)));
    const keys=await legacy.keys();
    // Earlier Android builds kept the original and a second CacheStorage entry.
    for(let start=0;start<keys.length;start+=32){
      await Promise.all(keys.slice(start,start+32)
        .filter(key=>originals.has(key.url)).map(key=>legacy.delete(key)));
    }
    const remaining=await assetCacheStats(legacy);
    return {count:entries.length+remaining.count,bytes:entries.reduce((sum,[,,size])=>sum+size,remaining.bytes)};
  }
  const downloadRows=new Map();
  const downloadOptions=$('download-item-options');
  let downloadOptionRow=null;
  let activeDownloadRenderFrame=0;
  const downloadItemBytes=bytes=>bytes<1000?`${bytes}B`:bytes<1e6?`${(bytes/1000).toFixed(1)}KB`:formatBytes(bytes);
  function scheduleActiveDownloadRender() {
    if(!activeDownloadRenderFrame){
      activeDownloadRenderFrame=requestAnimationFrame(()=>{activeDownloadRenderFrame=0;renderActiveDownloadQueue();});
    }
  }
  function closeDownloadOptions(restoreFocus=false) {
    if(!downloadOptionRow)return;
    const trigger=downloadOptionRow.querySelector('.download-row-options');
    downloadOptions.hidden=true;
    trigger.setAttribute('aria-expanded','false');
    if(restoreFocus&&trigger.isConnected)trigger.focus({preventScroll:true});
    downloadOptionRow=null;
  }
  function refreshDownloadOptions(item) {
    const prioritize=downloadOptions.querySelector('[data-option-action="prioritize"]');
    const hadFocus=document.activeElement===prioritize;
    prioritize.hidden=item.running;
    if(!prioritize.hidden||!hadFocus)return;
    downloadOptions.querySelector('[data-option-action="remove"]').focus({preventScroll:true});
  }
  function openDownloadOptions(row) {
    const sameRow=downloadOptionRow===row;
    closeDownloadOptions(sameRow);
    if(sameRow)return;
    const item=downloadItems.find(candidate=>candidate.id===row.dataset.downloadId);
    if(!item||item.awaiting||downloadBatch?.cancelRequested)return;
    const trigger=row.querySelector('.download-row-options');
    downloadOptionRow=row;
    refreshDownloadOptions(item);
    trigger.setAttribute('aria-expanded','true');
    downloadOptions.hidden=false;
    positionAnchoredMenu(downloadOptions,trigger.getBoundingClientRect());
    downloadOptions.querySelector('button:not([hidden])').focus({preventScroll:true});
  }
  function newActiveDownloadRow(item) {
    const row=document.createElement('article');
    row.className='download-queue-item';row.dataset.downloadId=item.id;
    row.innerHTML=`<div class="download-item-top"><strong></strong><span class="download-item-speed"></span>
      <button type="button" class="download-row-options row-options icon" aria-label="${esc(item.title)}的更多选项" aria-haspopup="menu" aria-controls="download-item-options" aria-expanded="false">${icon('more')}</button></div>
      <progress max="1" aria-label="下载进度"></progress><div class="download-item-bottom"><span></span><span></span></div>`;
    return row;
  }
  function renderActiveDownloadQueue() {
    if(view!=='activeDownloads')return;
    const cancelling=downloadBatch?.cancelRequested===true;
    const hasItems=downloadItems.length>0;
    $('download-pause').textContent=downloadPaused?'继续所有下载':'暂停所有下载';
    $('download-pause').disabled=!hasItems||cancelling;
    $('download-clear').disabled=(!hasItems&&!downloadResults.size&&!downloadRecent.size)||cancelling;
    $('download-queue-empty').hidden=hasItems;
    $('download-queue-section').hidden=!hasItems;
    const list=$('download-queue-items'),ids=new Set(downloadItems.map(item=>item.id));
    for(const [id,row] of downloadRows){
      if(ids.has(id))continue;
      if(downloadOptionRow===row)closeDownloadOptions();
      row.remove();downloadRows.delete(id);
    }
    let cursor=list.firstElementChild;
    for(const item of downloadItems){
      let row=downloadRows.get(item.id);
      if(!row){row=newActiveDownloadRow(item);downloadRows.set(item.id,row);}
      if(row!==cursor)list.insertBefore(row,cursor);
      cursor=row.nextElementSibling;
      row.querySelector('strong').textContent=item.title;
      row.querySelector('.download-item-speed').textContent=formatDownloadRate(item.running&&!downloadPaused?item.speed:0);
      row.querySelector('.download-row-options').disabled=cancelling||item.awaiting;
      if(downloadOptionRow===row){
        if(cancelling||item.awaiting)closeDownloadOptions();
        else refreshDownloadOptions(item);
      }
      const progress=row.querySelector('progress');
      if(item.total)progress.value=Math.min(1,item.bytes/item.total);
      else if(item.running&&!downloadPaused&&!cancelling)progress.removeAttribute('value');
      else progress.value=0;
      const detail=row.querySelector('.download-item-bottom');
      const status=cancelling?'正在取消':downloadPaused?'已暂停':item.running?'正在下载':'排队中';
      detail.firstElementChild.textContent=`${downloadKindLabels[item.kind]} · ${status}`;
      detail.lastElementChild.textContent=item.total?`${downloadItemBytes(item.bytes)}/${downloadItemBytes(item.total)}`:
        item.bytes?`已接收${downloadItemBytes(item.bytes)}`:'';
    }
    $('download-results-section').hidden=downloadResults.size===0;
    $('download-results').innerHTML=[...downloadResults].map(([kind,result])=>
      `<div><dt>${esc(downloadKindLabels[kind])}</dt><dd>${esc(result)}</dd></div>`).join('');
    $('download-recent-section').hidden=downloadRecent.size===0;
    $('download-recent').innerHTML=[...downloadRecent].reverse().map(([kind,result])=>
      `<div><dt>${esc(downloadKindLabels[kind])} · ${esc(result.title)}</dt><dd>${esc(formatDownloadRate(result.speed))}</dd></div>`).join('');
  }
  const downloadConcurrencyPicker=$('download-concurrency');
  downloadConcurrencyPicker.querySelector(`input[value="${downloadConcurrency}"]`).checked=true;
  downloadConcurrencyPicker.addEventListener('change',event=>changeDownloadConcurrency(event.target.value));
  $('download-pause').onclick=toggleDownloadPause;
  $('download-clear').onclick=clearDownloadQueue;
  $('download-queue-items').addEventListener('click',event=>{
    const trigger=event.target.closest('.download-row-options');
    if(trigger)openDownloadOptions(trigger.closest('.download-queue-item'));
  });
  downloadOptions.addEventListener('click',event=>{
    const action=event.target.closest('[data-option-action]')?.dataset.optionAction;
    if(!action||!downloadOptionRow)return;
    downloadCommand(action,downloadOptionRow.dataset.downloadId);
    closeDownloadOptions(true);
  });
  downloadOptions.addEventListener('keydown',event=>{
    if(event.key==='Tab'){closeDownloadOptions(true);return;}
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    event.preventDefault();
    const actions=[...downloadOptions.querySelectorAll('button:not([hidden])')];
    const direction=event.key==='ArrowDown'?1:-1;
    actions[(actions.indexOf(document.activeElement)+direction+actions.length)%actions.length]?.focus();
  });
  async function updateCacheStatus() {
    if (!('caches' in window)) {
      audioCacheStatus.textContent = coverCacheStatus.textContent = lyricCacheStatus.textContent = '此浏览器不支持本地缓存。';
      $('clear-audio-cache').disabled = $('clear-cover-cache').disabled = $('clear-lyric-cache').disabled = true;
      return;
    }
    try {
      const [audio,lyrics,covers]=await Promise.all([
        workerMessage({type:'AUDIO_STATS'}),caches.open(LYRIC_CACHE).then(assetCacheStats),coverCacheStats()
      ]);
      cacheBytes={audio:audio?.bytes??null,lyrics:lyrics.bytes,covers:covers.bytes};
      audioCacheStatus.textContent=audio?`已缓存${audio.count}首 · ${formatBytes(audio.bytes)}`:'正在检查缓存…';
      coverCacheStatus.textContent=`已缓存${covers.count}张专辑封面`;
      lyricCacheStatus.textContent=`已缓存${lyrics.count}份歌词`;
    } catch { cacheBytes=null;audioCacheStatus.textContent=coverCacheStatus.textContent=lyricCacheStatus.textContent='无法读取本地缓存。'; }
  }
  async function clearAllDownloadsAndCaches() {
    if(allCacheBusy)return;
    if(!('caches' in window)){showSystemMessage('此设备暂时无法访问本地缓存');return;}
    if(['clear-audio-cache','clear-lyric-cache','clear-cover-cache'].some(id=>$(id).disabled)) {
      showSystemMessage('已有缓存操作正在进行，请稍后再试');return;
    }
    allCacheBusy=true;notifyNativeSettings(true);
    try {
      if(downloadBatch?.id) {
        cancelDownloadBatch();
        const stopped=await workerMessage({type:'CANCEL_AUDIO_BATCH',id:downloadBatch.id},15000);
        if(stopped?.ok!==true){showSystemMessage('无法确认下载已停止，本次未清理，请重试');return;}
        if(downloadBatch?.active)finishDownloadBatch('cancelled');
      }
      const results=await Promise.allSettled([
        $('clear-audio-cache').onclick({includeDownloads:true}),$('clear-lyric-cache').onclick({reload:false}),$('clear-cover-cache').onclick()
      ]);
      await updateCacheStatus();await refreshDownloadedTracks();
      if(results.every(result=>result.status==='fulfilled'&&result.value===true))showSystemMessage('所有下载与缓存已删除');
      else showSystemMessage('部分缓存未能删除，请查看各缓存状态后重试');
    } catch {showSystemMessage('清理未完成，请重试');}
    finally {allCacheBusy=false;notifyNativeSettings(true);}
  }
  function cancelPreload(keep='') {
    preloadController?.abort();preloadController=null;
    navigator.serviceWorker?.controller?.postMessage({type:'CANCEL_PRELOAD',keep});
  }
  const audioCacheJobs=new Map();
  const audioDownloadProgress=new Map();
  async function cacheAudio(source) {
    const generation=audioCacheGeneration,preload=source!==audioSource(current||{src:''});
    if(!navigator.serviceWorker?.controller||(!audioBudget()&&(preload||!saveWhileListening||audio.paused)))return false;
    if(preload&&!preloadAllowed())return false;
    const existing=audioCacheJobs.get(source);
    if(existing?.generation===generation&&existing.preload===preload)return existing.promise;
    const job={generation,preload,promise:null};
    job.promise=workerMessage({type:'CACHE_AUDIO',source,preload},120000).then(result=>{
      const complete=generation===audioCacheGeneration&&result?.ok===true;
      if(complete){
        audioDownloadProgress.set(source,1);
        if(current&&source===audioSource(current))paintBufferedProgress();
      }
      return complete;
    })
      .finally(()=>{if(audioCacheJobs.get(source)===job)audioCacheJobs.delete(source);});
    audioCacheJobs.set(source,job);return job.promise;
  }
  if('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./audio-worker.js',{scope:'./'}).then(registration=>{
      navigator.serviceWorker.ready.then(()=>{syncPreloadPreference();reportShellVersion();});
    }).catch(()=>{});
    navigator.serviceWorker.addEventListener('controllerchange',()=>{
      if(downloadBatch?.active){
        try{downloadBatchWorker?.postMessage({type:'CANCEL_AUDIO_BATCH',id:downloadBatch.id});}catch{}
        finishDownloadBatch('error','下载任务因缓存服务更新中断，请重试；已完成的歌曲保留在缓存中');
      }
      syncPreloadPreference();reportShellVersion();
    });
    navigator.serviceWorker.addEventListener('message',event=>{
      if(event.data?.type==='AUDIO_DOWNLOAD_PROGRESS'){
        audioDownloadProgress.set(event.data.source,event.data.total>0?Math.min(.999,event.data.bytes/event.data.total):0);
        if(current&&event.data.source===audioSource(current))paintBufferedProgress();
      }
      if(event.data?.type==='AUDIO_CACHED'){
        audioDownloadProgress.set(event.data.source,1);
        if(current&&event.data.source===audioSource(current)){paintBufferedProgress();if(pendingResumePosition)useCompletedAudio();}
        updateCacheStatus();
        if(view==='downloads'){clearTimeout(downloadsRefreshTimer);downloadsRefreshTimer=setTimeout(()=>refreshDownloadedTracks(),1000);}
        if(current && event.data.source===audioSource(current))preloadNext();
      }
      if(event.data?.type==='REPORT_SHELL')reportShellVersion();
    });
  }
  async function cachedAudioUrl(source) {
    if (!('caches' in window)) return null;
    try { const response = await (await caches.open(AUDIO_CACHE)).match(source); return response?.status===200 && !response.headers.has('Content-Range') ? URL.createObjectURL(await response.blob()) : null; }
    catch { return null; }
  }
  function cachedAudioUrlBefore(source, timeout) {
    return new Promise(resolve=>{
      let expired=false;
      const timer=setTimeout(()=>{expired=true;resolve(null);},timeout);
      cachedAudioUrl(source).then(url=>{
        if(expired){if(url)URL.revokeObjectURL(url);return;}
        clearTimeout(timer);
        resolve(url);
      });
    });
  }
  document.querySelectorAll('[data-open-settings]').forEach(button=>button.addEventListener('click',updateCacheStatus));
  for (const [buttonId,cacheName,statusElement,invalidate,done] of [
    ['clear-audio-cache',AUDIO_CACHE,audioCacheStatus,()=>{audioCacheGeneration++;audioDownloadProgress.clear();paintBufferedProgress();cancelPreload();releasePrepared();},'音乐缓存已清理'],
    ['clear-cover-cache',COVER_CACHE,coverCacheStatus,()=>{coverCacheGeneration++;for(const blob of coverUrls.values())URL.revokeObjectURL(blob);coverUrls.clear();coverRequests.clear();coverFailures.clear();document.querySelectorAll('img[data-cover-bound]').forEach(img=>{coverObserver?.unobserve(img);observedCovers.delete(img);delete img.dataset.coverBound;img.src='./placeholder.svg';});},'专辑封面缓存已清理'],
  ]) $(buttonId).onclick = async options => {
    if(cacheName===AUDIO_CACHE&&downloadBatch?.active){showSystemMessage('请先取消下载，再清理音乐缓存');return false;}
    invalidate();
    $(buttonId).disabled = true;
    statusElement.textContent = '正在清理…';
    let cleared=false;
    try {
      if(cacheName===AUDIO_CACHE && navigator.serviceWorker?.controller){
        const result=await workerMessage({type:'CLEAR_AUDIO',includeDownloads:options?.includeDownloads===true},15000);
        if(result?.ok!==true)throw Error('清理失败');
      } else if(cacheName===AUDIO_CACHE&&options?.includeDownloads!==true) {
        throw Error('缓存服务尚未就绪');
      } else if(cacheName===COVER_CACHE&&navigator.serviceWorker?.controller) {
        const result=await workerMessage({type:'CLEAR_ASSET_CACHE',kind:'covers'},15000);
        if(result?.ok!==true)throw Error('清理失败');
      } else await caches.delete(cacheName);
      if(cacheName===AUDIO_CACHE)await caches.delete('roylyl-music-audio-v1');
      statusElement.textContent = done;cleared=true;
      if(cacheName===COVER_CACHE)hydrateCovers(document);
    }
    catch { statusElement.textContent = '清理失败，请重试。'; }
    $(buttonId).disabled = false;
    return cleared;
  };
  const shapes = {
    trash:'<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
    download:'<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
    share:'<path d="M12 16V3m-4 4 4-4 4 4M8 10H5v11h14V10h-3"/>',
    remove:'<path d="M5 12h14"/>',
    clear:'<path d="M4 5h16M9 5V3h6v2M6 5l1 16h10l1-16M10 9v8m4-8v8"/>',
    timer:'<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6m-3 0v3"/>',
    album:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    artist:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    play:'<path d="m9 5 11 7-11 7Z" fill="currentColor" stroke="none"/>',
    pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',
    prev:'<path d="M5 5v14m14-14L8 12l11 7Z"/>',
    next:'<path d="M19 5v14M5 5l11 7-11 7Z"/>',
    shuffle:'<path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 4-3 6-6s4-6 6-6h3m-4-4 4 4-4 4"/>',
    repeat:'<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>',
    one:'<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3m8-9 2-1v8"/>',
    heart:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
    deer:'<path d="M8 10C6 8 5 6 5 3m0 3L2 4m3 0 2-2m9 8c2-2 3-4 3-7m0 3 3-2m-3 0-2-2M8 11 5 9v3l3 2m8-3 3-2v3l-3 2M8 11v5c0 3 2 5 4 5s4-2 4-5v-5m-5 7 1 1 1-1"/><circle cx="10" cy="15" r=".65" fill="currentColor" stroke="none"/><circle cx="14" cy="15" r=".65" fill="currentColor" stroke="none"/>',
    city:'<path d="M3 21h18M4 21V10h5v11m0-15 6-3v18m0-12h5v12M6 13h1m-1 3h1m4-7h1m-1 3h1m-1 3h1m-1 3h1m5-6h1m-1 3h1m-1 3h1"/>',
    more:'<circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none"/>',
    down:'<path d="m6 9 6 6 6-6"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>',
    list:'<path d="M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1"/>',
    waveform:'<path d="M3 11v2m4-6v10m5-14v18m5-14v10m4-6v2"/>',
    locate:'<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
    toTop:'<path d="M5 4h14M6 13l6-6 6 6m-6-6v14"/>',
    playNext:'<path d="M4 5h10M4 9h7M4 13h5M4 17h5M16 12v8m-4-4h8"/>',
    back:'<path d="m10 5-7 7 7 7M3 12h18"/>', arrow:'<path d="m9 5 7 7-7 7"/>'
  };
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
  const setIcon = (id,name) => { const node=$(id);if(node._iconName!==name){node.innerHTML=icon(name);node._iconName=name;} };
  function setMarkup(id,markup){const node=$(id);if(node._markup!==markup){node.innerHTML=markup;node._markup=markup;}}
  for(const [id,name] of Object.entries({play:'play',prev:'prev',next:'next',repeat:'repeat','now-like':'heart','queue-toggle':'list','mobile-queue-toggle':'list','full-more':'more','close-settings':'back','close-full':'down','full-play':'play','full-prev':'prev','full-next':'next','full-like-mobile':'heart','full-queue-toggle':'list'}))setIcon(id,name);
  for(const [id,name] of Object.entries({
    'share-track':'share','download-track':'download','menu-album':'album','cancel-insertion':'remove',
    'clear-insertions':'clear','remove-pending':'remove','delete-downloaded-track':'trash','album-option-play':'play','album-option-download':'download',
    'download-option-prioritize':'toTop','download-option-remove':'trash',
    'full-audio-details':'waveform','full-share-action':'share','full-download-action':'download',
    'open-sleep-timer':'timer','full-menu-album':'album','full-clear-insertions':'clear'
  })){
    const button=$(id);button.innerHTML=icon(name)+'<span>'+button.textContent+'</span>';
  }

  if ('ResizeObserver' in window) {
    new ResizeObserver(entries => {
      const height=Math.ceil(entries[0].target.getBoundingClientRect().height);
      document.documentElement.style.setProperty('--player-height',height+'px');
    }).observe(document.querySelector('.player'));
    const fullTransportObserver=new ResizeObserver(()=>positionPlaybackFeedback());
    fullTransportObserver.observe(document.querySelector('.full-transport'));
    window.addEventListener('resize',positionPlaybackFeedback,{passive:true});
  }
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem('roy-music:' + key)) ?? fallback; } catch { return fallback; } };
  const save = (key, value) => { try { localStorage.setItem('roy-music:' + key, JSON.stringify(value)); } catch {} };
  let audioProperties = {};
  const favorites = new Set();
  let appleMusic=null, activePlaylist=null, appleError=false, artistContext=null;
  const preparedAudio=new Map();
  let prepareToken=0;
  function releasePrepared(){prepareToken++;for(const blob of preparedAudio.values())URL.revokeObjectURL(blob);preparedAudio.clear();}
  const failedAudioSources=new Set();
  let playbackBlocked=false, pausedPosition=null, pendingResumePosition=null, playbackRequestedAt=0, nextUp=[], insertionAnchor=null;
  let loadedTrackId=null, pendingTrackId=null, playbackHistory=[], historyCursor=-1, queueSignature='';
  let shuffleOrder=[],shuffleCursor=-1,historyAnchors=[],queueUndo=null,queueUndoTimer=null;
  const playbackRetries=RoylylPlaybackFeedback.createRetryController({isOnline:()=>true});
  let retryTicket=null,lastFailureToken=-1,retryWaiting=false;
  let tracks = [], albums = [], view = 'home', selected = null, current = null, queue = [], repeat = 'all', playToken = 0, lastSaved = 0;
  let sleepDeadline=Number(read('sleep-deadline',0))||0,sleepTick=null;
  if(!Number.isFinite(sleepDeadline)||sleepDeadline<0)sleepDeadline=0;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const time = n => { n = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); };
  const url = path => ROOT + path.split('/').map(encodeURIComponent).join('/');
  const audioSource = track => url(track.src)+'?v='+encodeURIComponent(track.audioRevision||'initial');
  const textCollator = new Intl.Collator('zh-CN',{numeric:true});
  const compareText = (a,b) => textCollator.compare(String(a ?? ''),String(b ?? ''));
  function compareField(a,b,field,direction) {
    if (field === 'release') {
      const ay = Number(a.year)||0, by = Number(b.year)||0;
      if (!ay || !by) return !ay && !by ? 0 : !ay ? 1 : -1;
      return direction*(ay-by);
    }
    return direction*compareText(field === 'artist' ? a.artist : a.title,field === 'artist' ? b.artist : b.title);
  }
  function compareItems(a,b) {
    if($('sort-primary').value==='default')return 0;
    const direction=$('sort-direction').value==='desc'?-1:1;
    const primary=compareField(a,b,$('sort-primary').value,direction);
    if(primary)return primary;
    const secondary=$('sort-secondary').value;
    if(secondary!=='none')return compareField(a,b,secondary,direction);
    return 0;
  }
  function updateSortControls() {
    const primary=$('sort-primary').value,secondary=$('sort-secondary');
    const fixedView=view==='playlist'||view==='favorites'||view==='downloads';
    const defaultOption=$('sort-primary').querySelector('option[value="default"]');
    defaultOption.disabled=!fixedView;defaultOption.hidden=!fixedView;
    if(primary==='default'){$('sort-secondary').value='none';$('sort-direction').value='asc';}
    if(secondary.value===primary)secondary.value='none';
    for(const option of secondary.options)option.disabled=option.value===primary;
    $('sort-primary').disabled=!!selected;
    secondary.disabled=!!selected||primary==='default';
    $('sort-direction').disabled=!!selected||primary==='default';
    syncMusicSelects();
  }
  let collectionSort={primary:'release',secondary:'none',direction:'asc'};
  const fixedSortView=()=>view==='playlist'||view==='favorites'||view==='downloads';
  function enterFixedSort() {
    if(!fixedSortView())collectionSort={primary:$('sort-primary').value,secondary:$('sort-secondary').value,direction:$('sort-direction').value};
    $('sort-primary').value='default';
  }
  function leaveFixedSort() {
    if(!fixedSortView())return;
    $('sort-primary').value=collectionSort.primary;
    $('sort-secondary').value=collectionSort.secondary;
    $('sort-direction').value=collectionSort.direction;
  }
  const normalize = s => String(s).normalize('NFKC').toLocaleLowerCase();
  const safePath = p => typeof p === 'string' && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some(x => x === '..') && !/^[a-z]+:/i.test(p);
  const coverRevisions=new Map();
  const coverAddress=(path,revision)=>{const source=new URL(url(path));if(revision)source.searchParams.set('v',revision);return source.href;};
  const coverSource = path => coverAddress(path,coverRevisions.get(path));
  const picture = t => coverSource(t.cover);
  const coverUrls = new Map(), coverRequests = new Map(), coverFailures = new Map();
  const coverPlaceholder='./placeholder.svg';
  const coverMarkupSource=path=>esc(path&&coverUrls.get(coverSource(path))||coverPlaceholder);
  async function cachedCover(path) {
    const source=coverSource(path),generation=coverCacheGeneration;
    if(coverUrls.has(source))return coverUrls.get(source);
    if(Date.now()-(coverFailures.get(source)||0)<30000)return null;
    if(coverRequests.has(source))return coverRequests.get(source);
    const request = (async () => {
      try {
        const cache = 'caches' in window ? await caches.open(COVER_CACHE) : null;
        let response = await cache?.match(source);
        if(response&&nativeCoverFiles) {
          // Preserve older offline entries when the original is absent.
          const original=await fetch(source,{method:'HEAD',cache:'no-store'}).catch(()=>null);
          if(original?.headers.get('X-RoyTools-Cover-Cache')==='1'){
            await cache.delete(source).catch(()=>{});
            response=null;
          }
        }
        if (!response) {
          response = await fetch(source);
          if (!response.ok) throw Error('Cover HTTP ' + response.status);
          if (cache && !nativeCoverFiles && generation === coverCacheGeneration) {
            try {
              await cache.put(source,response.clone());
              if (generation !== coverCacheGeneration) await cache.delete(source);
            } catch {}
          }
        }
        const blob=await response.blob();
        if(generation!==coverCacheGeneration)return null;
        const local = URL.createObjectURL(blob);
        const decoded=new Image();decoded.src=local;
        try{await decoded.decode();}catch{URL.revokeObjectURL(local);throw Error('封面解码失败');}
        if(generation!==coverCacheGeneration){URL.revokeObjectURL(local);return null;}
        coverFailures.delete(source);coverUrls.set(source,local);
        return local;
      } catch { coverFailures.set(source,Date.now());return null; }
      finally { if(coverRequests.get(source)===request)coverRequests.delete(source); }
    })();
    coverRequests.set(source,request);
    return request;
  }
  const observedCovers=new Set();
  async function loadCoverInto(img,path) {
    observedCovers.delete(img);
    coverObserver?.unobserve(img);
    if(!img.isConnected)return;
    const address=coverSource(path),generation=coverCacheGeneration,source=await cachedCover(path);
    if(img.isConnected&&generation===coverCacheGeneration&&img.dataset.coverBound===path&&img.dataset.coverSource===address){
      img.dataset.coverReady=String(!!source);
      if(img.getAttribute('src')!==(source||coverPlaceholder))img.src=source||coverPlaceholder;
    }
  }
  const coverObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) if (isIntersecting) loadCoverInto(target,target.dataset.coverBound);
  },{rootMargin:'300px'}) : null;
  function bindCover(img,path,eager=false) {
    if(!img||!path)return;
    const source=coverSource(path);
    if(img.dataset.coverBound===path&&img.dataset.coverSource===source&&img.dataset.coverGeneration===String(coverCacheGeneration)&&
      (img.dataset.coverReady==='true'||observedCovers.has(img)||Date.now()-(coverFailures.get(source)||0)<30000))return;
    coverObserver?.unobserve(img);observedCovers.delete(img);
    img.loading='eager';img.decoding='async';
    img.dataset.coverBound=path;img.dataset.coverSource=source;img.dataset.coverGeneration=String(coverCacheGeneration);
    img._retryCover=()=>{coverFailures.delete(source);return loadCoverInto(img,path);};
    // Cached artwork goes straight to its final URL without a placeholder round trip.
    if (coverUrls.has(source)) {
      img.dataset.coverReady='true';
      if(img.getAttribute('src')!==coverUrls.get(source))img.src=coverUrls.get(source);
    }
    else {
      if(!img.getAttribute('src')?.startsWith('blob:'))img.src=coverPlaceholder;
      img.dataset.coverReady='false';
      if (eager || !coverObserver) loadCoverInto(img,path);
      else {observedCovers.add(img);coverObserver.observe(img);}
    }
  }
  function hydrateCovers(root) {
    for(const img of observedCovers)if(!img.isConnected){coverObserver?.unobserve(img);observedCovers.delete(img);}
    root.querySelectorAll('img[data-cover-path]').forEach(img=>bindCover(img,img.dataset.coverPath));
  }
  let playerStatusText = '', statusNoticeTimer=null;
  const BUFFERING_STATUS = '正在缓冲...';
  function updateLoadingIndicator() {
    const loading = playerStatusText === BUFFERING_STATUS || !!pendingTrackId;
    for (const id of ['play','full-play']) {
      $(id).setAttribute('aria-busy', String(loading));
    }
    $('full-status').hidden=!loading;
  }
  const status = text => {
    const nativeMessage=typeof window.RoyToolsMusicBridge?.showToast==='function';
    if(nativeMessage && text && text!==BUFFERING_STATUS && text!==playerStatusText)showSystemMessage(text);
    playerStatusText = text;
    updateLoadingIndicator();
    clearTimeout(statusNoticeTimer);
    placePlaybackFeedback();
    const inlineText=!nativeMessage && text && text!==BUFFERING_STATUS ? text : '';
    $('player-status').textContent = inlineText;
    $('player-status').hidden=!inlineText;
    if(inlineText)statusNoticeTimer=setTimeout(()=>{$('player-status').hidden=true;},4000);
    $('player-status').classList.toggle('is-buffering', text === BUFFERING_STATUS);
    $('player-status').classList.toggle('is-message', !!text && text !== BUFFERING_STATUS);
    notifyNativePlayer();
  };
  let lyricRequest = 0, lyricGeneration = 0, lyricController = null;
  let lyricTrackId = '', lyricKey = '', lyricState = 'idle', lyricGroups = [], lyricMetadata = [], lyricActiveIndex = -1, lyricLoadedAt = 0;
  let nativeLyricMessage='',nativeLyricRetry=false;
  const lyricWrites=new Set();
  let lyricManualUntil = 0, lyricFollowTimer = null;
  const lyricTtl = Number.POSITIVE_INFINITY, lyricMissingTtl = 24 * 60 * 60 * 1000;
  const lyricResource = track => {
    const path = track.src.replace(/\.[^./?]+(?:\?.*)?$/i,'.lrc');
    const revision = track.lyricRevision || 'unversioned';
    const address=url(path) + (track.lyricRevision ? '?lyricRevision=' + encodeURIComponent(revision) : '');
    return {key:address,url:address};
  };
  async function openLyricCache() {
    try { return 'caches' in window ? await caches.open(LYRIC_CACHE) : null; } catch { return null; }
  }
  async function cachedLyric(cache,address) {
    try { return await cache?.match(address); } catch { return null; }
  }
  function lyricCacheAge(response) {
    const stored=Number(response?.headers.get('X-Roylyl-Cached-At')||0);
    return stored>0 ? Math.max(0,Date.now()-stored) : Infinity;
  }
  async function storeLyric(cache,resource,body,responseStatus,controller,generation) {
    if(!cache || controller.signal.aborted || generation!==lyricGeneration)return;
    const write=(async()=>{
      try { await cache.put(resource.url,new Response(body,{status:responseStatus,headers:{'Content-Type':'text/plain; charset=utf-8','X-Roylyl-Cached-At':String(Date.now())}})); }
      catch { /* Storage restrictions and quota failures must not hide a fetched lyric. */ }
    })();
    lyricWrites.add(write);try{await write;}finally{lyricWrites.delete(write);}
  }
  function lyricMessage(message,retry=false) {
    nativeLyricMessage=message;
    nativeLyricRetry=retry;
    $('full-lyrics').innerHTML = `<p class="lyrics-placeholder">${message}</p>${retry ? '<button type="button" class="secondary lyrics-retry">重试</button>' : ''}`;
    if(retry)$('full-lyrics').querySelector('button').onclick=()=>current&&loadLyrics(current,{force:true});
    notifyNativePlayer();
  }
  function renderLyrics() {
    if(!lyricGroups.length&&!lyricMetadata.length){lyricMessage('暂无歌词');return;}
    const box=$('full-lyrics');
    const renderLine = line => `<p class="lyric-line">${esc(line)}</p>`;
    const credits = lyricMetadata.map(line => `<div class="lyric-group">${renderLine(line)}</div>`).join('');
    box.innerHTML = credits + lyricGroups.map((group, index) =>
      `<div class="lyric-group${index===lyricActiveIndex?' is-active':''}" data-group="${index}">${group.lines.map(renderLine).join('')}</div>`
    ).join('');
    if(!lyricGroups.some(g=>g.time!==null))box.insertAdjacentHTML('beforeend','<span class="lyrics-unsynced">无时间轴</span>');
    scrollActiveLyric(false);
    nativeLyricMessage='';
    nativeLyricRetry=false;
    notifyNativePlayer();
  }
  function scrollActiveLyric(smooth=true){
    if(Date.now()<lyricManualUntil || lyricActiveIndex<0)return;
    const box=$('full-lyrics'),target=box.querySelector(`[data-group="${lyricActiveIndex}"]`);
    if(!target || !box.clientHeight)return;
    const reduceMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({top:box.scrollTop+target.getBoundingClientRect().top-box.getBoundingClientRect().top-box.clientHeight*.4,behavior:smooth&&!reduceMotion?'smooth':'instant'});
  }
  function pauseLyricFollow(){
    lyricManualUntil=Date.now()+8000;
    clearTimeout(lyricFollowTimer);
    lyricFollowTimer=setTimeout(()=>{lyricManualUntil=0;scrollActiveLyric(true);},8000);
  }
  for(const event of ['wheel','touchstart','touchmove','touchend','pointerdown'])$('full-lyrics').addEventListener(event,pauseLyricFollow,{passive:true});
  $('full-lyrics').addEventListener('keydown',event=>{if(/^(Arrow|Page|Home|End)/.test(event.key))pauseLyricFollow();});
  function updateLyricPosition(force=false) {
    if(!lyricGroups.some(group=>group.time!==null))return;
    const active=RoylylLyrics.currentLyricGroup(lyricGroups,savedPlaybackPosition());
    if(active===lyricActiveIndex&&!force)return;
    $('full-lyrics').querySelector('.lyric-group.is-active')?.classList.remove('is-active');
    lyricActiveIndex=active;
    $('full-lyrics').querySelector(`[data-group="${active}"]`)?.classList.add('is-active');
    scrollActiveLyric(!force);
    notifyNativePlayer();
  }
  audio.addEventListener('seeked',()=>{tracePlayback('audio-seeked');completePlaybackSeek();restorePlaybackPosition();rebasePlaybackClock();updateLyricPosition(true);syncPlaybackState();});
  audio.addEventListener('seeking',()=>{tracePlayback('audio-seeking');rebasePlaybackClock();syncPlaybackState();});
  async function loadLyrics(track,{force=false}={}) {
    if(!track?.src)return;
    const resource=lyricResource(track);
    const stateTtl=lyricState==='not-found'?lyricMissingTtl:lyricTtl;
    if(!force && lyricKey===resource.key && (lyricState==='loading'||((lyricState==='ready'||lyricState==='not-found')&&Date.now()-lyricLoadedAt<stateTtl)))return;
    lyricController?.abort();lyricPreloadController?.abort();
    if(force)lyricGeneration++;
    const controller=new AbortController(),request=++lyricRequest,generation=lyricGeneration;
    if(lyricTrackId!==track.id){
      clearTimeout(lyricFollowTimer);lyricManualUntil=0;$('full-lyrics').scrollTo({top:0,behavior:'instant'});
    }
    lyricController=controller;lyricTrackId=track.id;lyricKey=resource.key;lyricState='loading';lyricGroups=[];lyricMetadata=[];lyricActiveIndex=-1;
    lyricMessage('正在加载歌词…');
    const timer=setTimeout(()=>controller.abort('timeout'),10000);
    try{
      // Settle already-started prefetch writes so they cannot overwrite fresher text.
      await Promise.allSettled([...lyricWrites]);
      const cache=await openLyricCache();
      const cached=force?null:await cachedLyric(cache,resource.url);
      const age=lyricCacheAge(cached),cacheTtl=cached?.status===404?lyricMissingTtl:lyricTtl;
      let response,responseText,fromCache=false;
      if(cached && age<cacheTtl){response=cached;fromCache=true;}
      else {
        try{
          response=await fetch(resource.url,{signal:controller.signal,cache:force?'reload':'no-cache'});
          if(response.status>=500)throw Error('HTTP '+response.status);
          if(response.ok)responseText=await response.text();
          if(controller.signal.aborted)throw Error('aborted');
        }catch(error){
          if(controller.signal.aborted&&controller.signal.reason!=='timeout')throw error;
          if(cached?.ok){response=cached;fromCache=true;}else throw error;
        }
      }
      if(controller.signal.aborted&&!(fromCache&&controller.signal.reason==='timeout')){if(controller.signal.reason==='timeout')throw Error('timeout');return;}
      if(request!==lyricRequest||generation!==lyricGeneration||current?.id!==track.id)return;
      if(response.status===404||response.status===410){
        lyricState='not-found';lyricLoadedAt=fromCache?Date.now()-age:Date.now();lyricMessage('暂无歌词');
        if(!fromCache)await storeLyric(cache,resource,'',404,controller,generation);
        return;
      }
      if(!response.ok)throw Error('HTTP '+response.status);
      const text=fromCache?await response.text():responseText;
      if(controller.signal.aborted&&!(fromCache&&controller.signal.reason==='timeout')){if(controller.signal.reason==='timeout')throw Error('timeout');return;}
      if(request!==lyricRequest||generation!==lyricGeneration||current?.id!==track.id)return;
      if(/^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text))throw Error('Expected LRC, received HTML');
      const parsed=RoylylLyrics.parseLrc(text,track.title,track.artist);
      lyricGroups=parsed.groups;lyricMetadata=parsed.metadata;
      lyricLoadedAt=fromCache?Date.now()-age:Date.now();
      lyricState=parsed.diagnostic==='empty'?'not-found':'ready';
      if(lyricState==='ready'){renderLyrics();updateLyricPosition(true);}else lyricMessage('暂无歌词');
      if(!fromCache)await storeLyric(cache,resource,text,parsed.diagnostic==='empty'?404:200,controller,generation);
    }catch(error){
      if(controller.signal.aborted && controller.signal.reason!=='timeout')return;
      if(request===lyricRequest&&generation===lyricGeneration&&current?.id===track.id){lyricState='error';lyricMessage('歌词加载失败',true);}
    }finally{clearTimeout(timer);if(lyricController===controller)lyricController=null;}
  }
  $('clear-lyric-cache').onclick=async(options={})=>{
    lyricGeneration++;lyricPreloadController?.abort();lyricRequest++;lyricController?.abort();lyricController=null;lyricKey='';lyricState='idle';lyricGroups=[];lyricMetadata=[];lyricActiveIndex=-1;
    $('clear-lyric-cache').disabled=true;$('lyric-cache-status').textContent='正在清理…';
    let cleared=false;
    try{
      await Promise.allSettled([...lyricWrites]);
      if(navigator.serviceWorker?.controller) {
        const result=await workerMessage({type:'CLEAR_ASSET_CACHE',kind:'lyrics'},15000);
        if(result?.ok!==true)throw Error('清理失败');
      } else if('caches' in window)await caches.delete(LYRIC_CACHE);
      $('lyric-cache-status').textContent='歌词缓存已清理';cleared=true;
    }
    catch{$('lyric-cache-status').textContent='清理失败，请重试。';}
    $('clear-lyric-cache').disabled=false;
    if(current&&options?.reload!==false)loadLyrics(current,{force:true});
    return cleared;
  };
  let lyricPreloadController = null,lyricPreloadRequest=0;
  async function preloadNextLyrics(track) {
    const request=++lyricPreloadRequest,generation=lyricGeneration;
    lyricPreloadController?.abort();
    lyricPreloadController = null;
    if(current?.id !== track.id || !('caches' in window)||!preloadAllowed()||!audioBudget()||audio.paused||pendingTrackId)return;
    const ready=await cacheAudio(audioSource(track));
    if(!ready||request!==lyricPreloadRequest||generation!==lyricGeneration||current?.id!==track.id||!preloadAllowed()||audio.paused)return;
    const next=nextPreloadTrack();
    if(!next?.src || next.id===track.id)return;
    const controller=new AbortController(),resource=lyricResource(next);
    lyricPreloadController=controller;
    const timer=setTimeout(()=>controller.abort(),10000);
    try {
      const cache=await openLyricCache();
      if(!cache)return;
      const hit=await cachedLyric(cache,resource.url);
      if(hit && lyricCacheAge(hit)<(hit.status===404?lyricMissingTtl:lyricTtl))return;
      const response=await fetch(resource.url,{signal:controller.signal,cache:'no-cache'});
      if(response.status===404||response.status===410){await storeLyric(cache,resource,'',404,controller,generation);return;}
      if(!response.ok)return;
      const text=await response.text();
      if(/^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text))return;
      const parsed=RoylylLyrics.parseLrc(text,next.title,next.artist);
      await storeLyric(cache,resource,text,parsed.diagnostic==='empty'?404:200,controller,generation);
    }catch { /* Optional prefetch never changes current playback or lyric state. */ }
    finally {clearTimeout(timer);if(lyricPreloadController===controller)lyricPreloadController=null;}
  }
  const artistNames = value => String(value || '').split(/\s+(?:&|／|\/)\s+|[、;；]/).map(name=>name.trim()).filter(Boolean);
  const matchesArtist = (track, artist) => !artist || track.albumArtist === artist || artistNames(track.artist).includes(artist);
  const hasViewFilters=()=>!!($('search').value.trim() || $('artist').value && $('artist').value!==artistContext);
  function filtered() {
    const q = normalize($('search').value.trim()), artist = $('artist').value;
    return tracks.filter(t => matchesArtist(t, artist) && (!q || normalize(t.title + ' ' + t.artist + ' ' + (t.albumArtist || '') + ' ' + t.album).includes(q)) && (view !== 'favorites' || favorites.has(t.id)));
  }
  const trackIndex=new Map();
  const get = id => trackIndex.get(id);
  const moreMenu = $('track-more-menu');
  let moreButton = null, moreTrackId = null, moreQueueEntry = null;
  function closeTrackMenu(restoreFocus=false) {
    moreMenu.hidden = true;
    if (moreButton?.isConnected) {
      moreButton.setAttribute('aria-expanded','false');
      if (restoreFocus) moreButton.focus({preventScroll:true});
    }
    moreButton = null;
    moreTrackId = null;moreQueueEntry=null;
  }
  function artistMenu(track,container) {
    const names=track?artistNames(track.artist):[];
    container.innerHTML=names.length===1?`<button type="button" role="menuitem" data-artist-link="${esc(names[0])}">${icon('artist')}<span>查看歌手</span></button>`:names.length?`<button type="button" role="menuitem" data-view-artists aria-expanded="false">${icon('artist')}<span>查看歌手</span></button><div class="artist-choices" role="group" aria-label="选择歌手" hidden>${names.map(name=>`<button type="button" role="menuitem" data-artist-link="${esc(name)}">${icon('artist')}<span>${esc(name)}</span></button>`).join('')}</div>`:'';
  }
  function positionAnchoredMenu(menu,rect) {
    const viewport=window.visualViewport,margin=12,gap=8;
    const left=(viewport?.offsetLeft||0)+margin;
    const top=(viewport?.offsetTop||0)+margin;
    const right=left+(viewport?.width||innerWidth)-2*margin;
    const bottom=top+(viewport?.height||innerHeight)-2*margin;
    menu.style.maxWidth=`${right-left}px`;
    menu.style.maxHeight=`${bottom-top}px`;
    const below=Math.max(0,bottom-Math.max(top,rect.bottom+gap));
    const above=Math.max(0,Math.min(bottom,rect.top-gap)-top);
    const height=menu.offsetHeight;
    const openBelow=below>=height||below>=above;
    if(Math.max(above,below)>=Math.min(height,144)){
      menu.style.maxHeight=`${openBelow?below:above}px`;
    }
    const x=Math.max(left,Math.min(rect.right-menu.offsetWidth,right-menu.offsetWidth));
    const proposed=openBelow?rect.bottom+gap:rect.top-menu.offsetHeight-gap;
    const y=Math.max(top,Math.min(proposed,bottom-menu.offsetHeight));
    menu.style.left=`${x}px`;menu.style.top=`${y}px`;
  }
  function positionTrackMenu() {
    if(moreButton)positionAnchoredMenu(moreMenu,moreButton.getBoundingClientRect());
  }
  function openTrackMenu(button) {
    if (moreButton === button && !moreMenu.hidden) { closeTrackMenu(true); return; }
    closeTrackMenu();
    moreButton = button;
    const row=button.closest('.track-row'),queueRow=row?.classList.contains('queue-track-row');
    const downloadedRow=row?.classList.contains('download-row');
    moreTrackId = button.dataset.more||row?.dataset.track;
    button.setAttribute('aria-expanded','true');
    (button.closest('#full-player') || document.body).append(moreMenu);
    moreMenu.hidden = false;
    const track=get(moreTrackId);$('menu-album').dataset.trackAlbum=moreTrackId;
    $('share-track').hidden=!!downloadedRow;
    $('download-track').hidden=!!downloadedRow;
    $('delete-downloaded-track').hidden=!downloadedRow;
    $('menu-album').hidden=queueRow||downloadedRow;
    $('menu-artists').hidden=queueRow||downloadedRow;
    $('menu-album').disabled=!track?.albumKey;
    $('download-track').disabled=!canPlay(track);
    artistMenu(track,$('menu-artists'));
    moreQueueEntry=queueRow?queueEntryForRow(row,true):null;
    $('cancel-insertion').hidden=!moreQueueEntry?.inserted;
    $('cancel-insertion').dataset.cancelInsertion=moreTrackId;
    $('clear-insertions').hidden=queueRow||downloadedRow||!nextUp.length;
    $('remove-pending').hidden=!moreQueueEntry||moreQueueEntry.inserted;
    positionTrackMenu();
    $(downloadedRow?'delete-downloaded-track':'share-track').focus({preventScroll:true});
  }
  async function shareTrack(t,notify=message=>status(message)) {
    if (!t) return;
    const id=encodeURIComponent(t.id).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
    const root='https://roylyl.top/music/';
    const link=catalogSync.hasSharePage(t.id)&&t.id!=='.'&&t.id!=='..'?`${root}share/${id}`:`${root}?track=${id}&full=1`;
    if(nativeCall('share',link,'',''))return;
    if (navigator.share) {
      try { await navigator.share({url:link}); return; }
      catch (error) { if (error.name === 'AbortError') return; }
    }
    try { await copyText(link); notify('分享链接已复制'); }
    catch { window.prompt('复制歌曲分享链接',link); }
  }
  const FAVORITE_NOTICE='你不能点击，这个按钮仅限Roylyl操作';
  let favoriteNoticeTimer=null;
  const isFavorite = id => !!id && favorites.has(id);
  function syncFavoriteButtons() {
    for (const button of document.querySelectorAll('#now-like,#full-like-mobile')) {
      const id = button.dataset.like || current?.id;
      const liked = isFavorite(id);
      button.setAttribute('aria-pressed', String(liked));
      button.setAttribute('aria-label', `${liked ? '已喜欢' : '未喜欢'}${button.dataset.like ? '：' + (get(id)?.title || '') : ''}`);
    }
  }
  const canPlay = t => !!t?.src;
  $('download-track').onclick=()=>{
    const track=get(moreTrackId);
    closeTrackMenu();
    if(canPlay(track))return downloadAll([track],'歌曲《'+track.title+'》');
  };
  function playlistTracks(ids) {
    return ids.map(id=>{const e=appleMusic.entries[id],t=get(e.trackId);return {...(t||{}),id:t?.id||'apple:'+id,appleId:id,title:e.title,artist:e.artist,album:e.album,year:t?.year||e.year||0,duration:t?.duration||e.duration,src:t?.src||'',sourceStatus:e.sourceStatus,sourceUrl:e.sourceUrl};});
  }
  function browsedPlaylistHasCurrent() {
    if(!current||!appleMusic||!['playlist','favorites'].includes(view))return false;
    const ids=view==='favorites'?appleMusic.favorites:activePlaylist?.entries||[];
    return ids.some(id=>appleMusic.entries[id]?.trackId===current.id);
  }
  function updatePlaylistNavigation() {
    const control=$('playlist-navigation');
    control.hidden=!!window.RoyToolsMusicBridge||!['playlist','favorites'].includes(view);
    $('playlist-locate').hidden=!browsedPlaylistHasCurrent();
    if(control.hidden)control.open=false;
  }
  function playlistLocation(action) {
    if(!['playlist','favorites'].includes(view)||isFullOpen())return;
    $('playlist-navigation').open=false;
    if(action==='playlist-current')locateCurrentTrack();
    else if(!nativeLibraryPageKey()||!nativeCall('locateLibraryTrack',nativeLibraryPageKey(),'')){
      window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
    }
  }
  function locateCurrentTrack() {
    if(!browsedPlaylistHasCurrent())return;
    let index=($('songs')._songRows||[]).findIndex(t=>t.id===current.id);
    if(index<0){$('search').value='';$('artist').value='';render();rememberNavigation();index=($('songs')._songRows||[]).findIndex(t=>t.id===current.id);}
    if(index<0)return;
    const pageKey=nativeLibraryPageKey();
    if(pageKey&&nativeCall('locateLibraryTrack',pageKey,current.id))return;
    $('songs')._mountSongIndex?.(index);
    const row=[...$('songs').querySelectorAll('.track-row[data-track]')].find(row=>row.dataset.track===current.id);
    row?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
  }
  function playlistRows(list, offset=0) {
    return list.map((t,i)=>canPlay(t)?trackRows([t],false,i+offset):`<div class="track-row unavailable"><div class="track-copy"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></div><span class="source-label" title="音源尚未入库">${t.sourceUrl?`<a href="${esc(t.sourceUrl)}" target="_blank" rel="noopener noreferrer">${t.sourceStatus==='purchasable'?'待购入':'外部收听'} ↗</a>`:'待补音源'}</span></div>`).join('');
  }
  const navigationKey='roylyl-music-navigation';
  // WebView history survives a reload but not a new process. Store only routes, never menus or search text.
  const launchPage=history.state?.[navigationKey]?null:read('last-page',null);
  let restoringPage=false,playerSource=null;
  function musicRoute() {
    const fullOpen=isFullOpen();
    return {view,album:selected?.tracks[0]?.id,artist:artistContext,playlist:activePlaylist?.id,
      full:fullOpen,tab:fullOpen?full.querySelector('.full-shell').dataset.mobileView:undefined};
  }
  function saveMusicPage() {
    if(!nativeCatalogReady||historyBackPending||restoringPage||applyingMotion)return;
    save('last-page',{...musicRoute(),playerSource:playerOriginDepth===null?undefined:playerSource});
  }
  function restoreLibraryRoute(page) {
    if(page.view==='playlist'||page.view==='favorites')openMusicPage('playlists');
    if(['downloads','activeDownloads','cacheSettings'].includes(page.view))openMusicPage('settings');
    if(page.view==='playlist')showPlaylist(page.playlist);
    else openMusicPage(page.view);
    if(page.view==='albums'){
      if(page.album)openAlbum(albums.find(a=>a.tracks.some(t=>t.id===page.album)));
      else if(page.artist&&[...$('artist').options].some(o=>o.value===page.artist))openArtist(page.artist);
    }
    if(page.full===true&&current){
      setFullView(page.tab==='lyrics'?'lyrics':'cover');
      openFull();
    }
  }
  function restoreMusicPage(page) {
    restoringPage=true;
    try {
      // A destination opened from Now Playing must return to the player, even after process recreation.
      if(page.view==='albums'&&page.playerSource?.full===true&&current){
        const album=page.album&&albums.find(a=>a.tracks.some(t=>t.id===page.album));
        const artist=page.artist&&[...$('artist').options].some(o=>o.value===page.artist);
        restoreLibraryRoute(page.playerSource);
        if(album||artist)navigateFromPlayer(()=>album?openAlbum(album):openArtist(page.artist));
      } else {
        restoreLibraryRoute(page);
      }
    } finally {restoringPage=false;}
  }
  let navigationDepth=history.state?.[navigationKey]?.depth||0, navigationReady=false;
  let fullPageScroll=null, playerOriginDepth=null, openingPlayerDestination=false;
  let motionSequence=0, applyingMotion=null, committedMotion=null;
  let historyBackPending=false, historyBackTimeout, rootNavigationState;
  function runMusicNavigation(direction, update) {
    if(historyBackPending)return;
    if(restoringPage||applyingMotion||!nativeReady||!window.RoyToolsMusicBridge)return update();
    applyingMotion={id:++motionSequence,direction};
    try{return update();}
    finally{if(!historyBackPending)commitMusicNavigation();}
  }
  function commitMusicNavigation() {
    if(applyingMotion)committedMotion=applyingMotion;
    applyingMotion=null;
    notifyNativeNavigation();
  }
  function navigationSnapshot(){const fullOpen=isFullOpen();return {pageSchema:2,view,album:selected?.key||null,playlist:activePlaylist?.id||null,query:$('search').value,artist:$('artist').value,artistContext,sort:['sort-primary','sort-secondary','sort-direction'].map(id=>$(id).value),collectionSort,scroll:fullOpen?fullPageScroll??scrollY:scrollY,depth:navigationDepth,full:fullOpen,playerOriginDepth};}
  function rememberNavigation(){
    if(!navigationReady||historyBackPending)return;
    const snapshot=navigationSnapshot();
    if(snapshot.full&&!history.state?.[navigationKey]?.full){
      history.replaceState({...history.state,[navigationKey]:{...snapshot,full:false}},'');
      history.pushState({...history.state,[navigationKey]:snapshot},'');
    }else history.replaceState({...history.state,[navigationKey]:snapshot},'');
  }
  function beginNavigation(){
    if(!openingPlayerDestination)rememberNavigation();
  }
  function finishNavigation(){navigationDepth++;window.scrollTo({top:0,behavior:'instant'});history.pushState({[navigationKey]:navigationSnapshot()},'');if(selected || view==='albums'&&artistContext)$('back-albums').innerHTML=icon('back')+'返回上一页';}
  function restoreNavigation(state){
    if(!state)return;
    view=state.view||'home';selected=albums.find(a=>a.key===state.album)||null;activePlaylist=appleMusic?.playlists.find(p=>p.id===state.playlist)||null;
    if(view==='playlist'&&!activePlaylist)view='playlists';
    artistContext=state.artistContext||null;
    $('search').value=state.query||'';$('artist').value=state.artist||'';collectionSort=state.collectionSort||collectionSort;
    ['sort-primary','sort-secondary','sort-direction'].forEach((id,i)=>{if(state.sort?.[i])$(id).value=state.sort[i];});
    navigationDepth=state.depth||0;playerOriginDepth=state.playerOriginDepth??null;render();
    if(view==='downloads')refreshDownloadedTracks();
    if(state.full)openFull(true);else hideFull();
    window.scrollTo({top:state.scroll||0,behavior:'instant'});
  }
  let scrollSaveTimer;window.addEventListener('scroll',()=>{clearTimeout(scrollSaveTimer);scrollSaveTimer=setTimeout(rememberNavigation,150);},{passive:true});
  function popNavigation(steps=1){
    if(historyBackPending||!Number.isInteger(steps)||steps<1)return;
    historyBackPending=true;
    historyBackTimeout=setTimeout(()=>{
      historyBackPending=false;
      restoreNavigation(rootNavigationState);
      rememberNavigation();
      commitMusicNavigation();
    },500);
    history.go(-steps);
  }
  window.addEventListener('popstate',event=>{
    clearTimeout(historyBackTimeout);
    historyBackPending=false;
    if(navigationReady){
      const state=event.state?.[navigationKey];
      restoreNavigation(state||rootNavigationState);
      if(!state)rememberNavigation();
      commitMusicNavigation();
    }
  });
  if('scrollRestoration' in history)history.scrollRestoration='manual';
  function openArtist(name){
    if(view==='albums'&&!selected&&artistContext===name)return false;
    runMusicNavigation('push',()=>{
      beginNavigation();leaveFixedSort();view='albums';selected=null;activePlaylist=null;
      artistContext=name;$('search').value='';$('artist').value=name;render();finishNavigation();
      $('back-albums').focus({preventScroll:true});
    });
    return true;
  }
  function showPlaylist(id) {
    if(view==='playlist'&&activePlaylist?.id===id&&!$('search').value&&!$('artist').value)return;
    const playlist=appleMusic?.playlists.find(p=>p.id===id);if(!playlist)return;
    runMusicNavigation('push',()=>{
      beginNavigation();activePlaylist=playlist;enterFixedSort();
      view='playlist';selected=null;artistContext=null;$('search').value='';$('artist').value='';render();finishNavigation();
    });
  }
  function artistLinks(value, alwaysClickable = false) {
    if(!alwaysClickable && matchMedia('(max-width:700px)').matches)return artistNames(value).map(esc).join(' &amp; ');
    return artistNames(value).map(name=>`<button type="button" class="text-link artist-link" data-artist-link="${esc(name)}">${esc(name)}</button>`).join('<span aria-hidden="true"> &amp; </span>');
  }
  function albumLink(t, extraClass='') {
    if(matchMedia('(max-width:700px)').matches && !extraClass)return `<span>${esc(t.album)}</span>`;
    return `<button type="button" class="text-link ${extraClass}" data-track-album="${esc(t.id)}" title="打开专辑：${esc(t.album)}">${esc(t.album)}</button>`;
  }
  function trackCover(t) {
    return `<img class="track-cover" src="${coverMarkupSource(t.cover)}"${t.cover ? ` data-cover-path="${esc(t.cover)}"` : ''} alt="" width="44" height="44" loading="lazy">`;
  }
  async function refreshDownloadedTracks(showLoading=false) {
    const request=++downloadsRequest;
    if(showLoading||downloadsLoadState==='idle'){downloadsLoadState='loading';if(view==='downloads')render();}
    const result=await workerMessage({type:'AUDIO_DOWNLOADS'},10000);
    if(request!==downloadsRequest)return;
    if(result?.ok!==true||!Array.isArray(result.sources)) {
      downloadsLoadState='error';if(view==='downloads')render();return;
    }
    const sources=new Set(result.sources.filter(source=>typeof source==='string'));
    const changed=downloadsLoadState!=='ready'||sources.size!==downloadedSources.size||[...sources].some(source=>!downloadedSources.has(source));
    downloadedSources=sources;downloadsLoadState='ready';if(changed&&view==='downloads')render();
  }
  function downloadedRows(list) {
    return list.map(track=>{
      const playing=current?.id===track.id&&!audio.paused&&!pendingTrackId;
      return `<div class="track-row download-row${playing?' current':''}" data-track="${esc(track.id)}"><button type="button" class="track-start downloaded-song" data-play="${esc(track.id)}">${trackCover(track)}<span class="track-copy"><strong>${esc(track.title)}</strong><small>${esc(track.artist)}</small></span></button><button class="icon row-options" type="button" data-more="${esc(track.id)}" aria-label="${esc(track.title)}的更多选项" aria-haspopup="menu" aria-controls="track-more-menu" aria-expanded="false" ${downloadDeletes.has(track.id)?'disabled':''}>${icon('more')}</button></div>`;
    }).join('');
  }

  async function deleteDownloadedTrack(id,button) {
    if(view!=='downloads'||allCacheBusy)return;
    const track=get(id);if(!track?.src||downloadDeletes.has(id))return;
    const source=audioSource(track);
    if(downloadBatch?.active&&downloadBatchTitles.has(source)){showSystemMessage('这首歌曲正在下载任务中，请先取消下载');return;}
    if(!confirm(`删除下载\n确定删除《${track.title}》的离线音频？`))return;
    downloadDeletes.add(id);button.disabled=true;
    const result=await workerMessage({type:'DELETE_AUDIO',source},15000);
    downloadDeletes.delete(id);
    if(result?.ok===true) {
      downloadedSources.delete(source);prepareToken++;
      const prepared=preparedAudio.get(source);if(prepared){URL.revokeObjectURL(prepared);preparedAudio.delete(source);}
      if(view==='downloads')render();updateCacheStatus();showSystemMessage('已删除《'+track.title+'》的下载');
    } else {if(button.isConnected)button.disabled=false;showSystemMessage(result?.reason||'删除失败，请重试');}
  }
  function trackRows(list, inQueue = false, offset = 0) {
    return list.map((t,i)=>{
      const repeated=inQueue&&!t._queueCurrent, chosen=current?.id===t.id&&!repeated;
      const playing=chosen&&!audio.paused&&!pendingTrackId, number=String(i+offset+1).padStart(2,'0');
      const subtitle=inQueue?`${artistLinks(t.artist)} · ${albumLink(t)}`:esc(t.artist);
      const title=esc(t.title),id=esc(t.id),liked=isFavorite(t.id);
      return `<div class="track-row${playing?' current':''}" data-track="${id}"${repeated?' data-queued-repeat="true"':''}${t._queueInserted?' data-queue-inserted="true"':''}>
        <button class="track-no" data-number="${number}" data-play="${id}" aria-label="播放${title}">${chosen?'♫':number}</button>
        <div class="track-start"><button class="track-art-play" data-play="${id}" aria-label="播放${title}">${trackCover(t)}</button><div class="track-copy"><button class="track-title-play" data-play="${id}"><strong>${title}</strong></button><small>${subtitle}<span class="track-inline-time"> · ${time(t.duration)}</span></small></div></div>
        <button class="icon track-next" type="button" data-next="${id}" title="下一首播放" aria-label="下一首播放：${title}">${icon('playNext')}</button>
        <button class="icon favorite-locked" title="${FAVORITE_NOTICE}" data-like="${id}" aria-label="Apple Music${liked?'已喜欢':'未喜欢'}：${title}" aria-pressed="${liked}">${icon('heart')}</button>
        <button class="icon track-more" type="button" data-more="${id}" aria-label="${title}的更多选项" aria-haspopup="menu" aria-expanded="false">${icon('more')}</button>
      </div>`;
    }).join('');
  }
  let songChunksObserver=null;
  const songPageCache=new Map();
  function stashSongPage() {
    const root=$('songs'),page=root._songPage;
    songChunksObserver?.disconnect();songChunksObserver=null;
    if(root._songFocusHandler)root.removeEventListener('focusin',root._songFocusHandler);
    root._songFocusHandler=null;root._songPage=null;
    if(!page||!root.childNodes.length)return;
    // Keep a few light pages, never retain an entire fully mounted large library.
    if(root.querySelectorAll('.track-row').length>160)return;
    page.nodes=document.createDocumentFragment();
    while(root.firstChild)page.nodes.append(root.firstChild);
    songPageCache.delete(page.key);songPageCache.set(page.key,page);
    while(songPageCache.size>3)songPageCache.delete(songPageCache.keys().next().value);
  }

  // Keep the complete playback list in _tracks; create only nearby visual rows.
  function renderSongList(rows, playlist=false,downloads=false) {
    const root=$('songs'), chunkSize=16;
    if(nativeLibraryPageKey()){
      root._tracks=playlist?rows.filter(canPlay):rows;root._songRows=rows;
      root._mountSongIndex=null;root.replaceChildren();return;
    }
    const key=downloads?null:JSON.stringify([coverCacheGeneration,innerWidth,view,selected?.key,activePlaylist?.id,playlist,rows.map(t=>[t.id,t.title,t.artist,t.album,t.cover,coverRevisions.get(t.cover),t.duration,t.src,isFavorite(t.id)])]);
    const cached=key&&songPageCache.get(key);
    if(cached){
      songPageCache.delete(key);root.replaceChildren(cached.nodes);root._tracks=cached.tracks;root._songRows=cached.rows;root._songPage=cached;
      root._mountSongIndex=cached.mount;root._songFocusHandler=cached.focus;
      if(cached.focus)root.addEventListener('focusin',cached.focus);
      songChunksObserver=cached.observer;
      for(const chunk of root.querySelectorAll('.song-chunk'))if(!chunk._mounted)songChunksObserver?.observe(chunk);
      root.querySelectorAll('.is-pressed').forEach(row=>row.classList.remove('is-pressed'));
      hydrateCovers(root);return;
    }
    const page={key,rows,tracks:playlist?rows.filter(canPlay):rows,mount:null,focus:null,observer:null};
    root._songPage=key?page:null;
    songChunksObserver?.disconnect();
    root._tracks=playlist?rows.filter(canPlay):rows;root._songRows=rows;
    const markup=(items,offset)=>downloads?downloadedRows(items,offset):playlist?playlistRows(items,offset):trackRows(items,false,offset);
    if(!('IntersectionObserver' in window)||rows.length<=chunkSize){
      root._mountSongIndex=null;root.innerHTML=markup(rows,0);hydrateCovers(root);return;
    }
    root.replaceChildren();
    const chunks=[];
    const mount=chunk=>{
      if(chunk._mounted||chunk.parentElement!==root)return;
      chunk._mounted=true;
      chunk.innerHTML=markup(rows.slice(chunk._offset,chunk._offset+chunkSize),chunk._offset);
      chunk.style.minHeight='';
      songChunksObserver?.unobserve(chunk);
      hydrateCovers(chunk);
    };
    const observer=new IntersectionObserver(entries=>{
      if(songChunksObserver!==observer)return;
      for(const entry of entries)if(entry.isIntersecting)mount(entry.target);
    },{rootMargin:'600px 0px'});
    songChunksObserver=observer;
    for(let offset=0;offset<rows.length;offset+=chunkSize){
      const chunk=document.createElement('div');chunk.className='song-chunk';chunk._offset=offset;
      root.append(chunk);chunks.push(chunk);
    }
    root._mountSongIndex=index=>mount(chunks[Math.floor(index/chunkSize)]);
    page.mount=root._mountSongIndex;page.observer=observer;
    mount(chunks[0]);
    // Measure the current responsive row once so placeholders preserve scroll position.
    const rowHeight=chunks[0].firstElementChild.getBoundingClientRect().height;
    for(const chunk of chunks.slice(1)){
      chunk.style.minHeight=Math.min(chunkSize,rows.length-chunk._offset)*rowHeight+'px';
      songChunksObserver.observe(chunk);
    }
    // Keyboard users can continue into the next chunk without needing to scroll first.
    root._songFocusHandler=event=>{
      const chunk=event.target.closest('.song-chunk');
      if(chunk?.nextElementSibling)mount(chunk.nextElementSibling);
    };
    page.focus=root._songFocusHandler;
    root.addEventListener('focusin',root._songFocusHandler);
  }
  let albumGridKey='';
  function renderAlbumGrid(visible) {
    const key=JSON.stringify([catalogVersion,coverCacheGeneration,innerWidth,visible.map(a=>a.key)]);
    if(albumGridKey===key)return;
    setMarkup('albums',visible.map(a => `<article class="album-card"><div class="art"><button class="album-cover-open" data-album="${esc(a.key)}" aria-label="查看${esc(a.title)}，${a.tracks.length}首"><img src="${coverMarkupSource(a.tracks[0].cover)}" data-cover-path="${esc(a.tracks[0].cover)}" alt="${esc(a.title)}封面" loading="lazy" width="240" height="240"></button><button class="open-album" data-album-play="${esc(a.key)}" aria-label="播放专辑${esc(a.title)}">${icon('play')}</button></div><h3><button class="album-title-open" data-album="${esc(a.key)}">${esc(a.title)}</button></h3><p>${esc(a.artist)}</p><p>${albumDetails(a)}</p></article>`).join(''));
    hydrateCovers($('albums'));
    albumGridKey=key;
  }
  function albumDetails(album) {
    const category=album.key.startsWith('live/')?'现场录音':album.key.startsWith('collections/')?'精选合集':'专辑/单曲';
    return [album.year>0?album.year:null,album.tracks.length+'首',category].filter(Boolean).join(' · ');
  }

  function confirmCollectionDownload(tracks,scope) {
    if(confirm('确认下载\n将下载缺少的曲目、对应歌词和专辑封面，供离线使用。')){
      return downloadAll(tracks,scope,'mixed');
    }
  }

  const albumOptions=$('album-options');
  let albumOptionTarget=null;
  let albumOptionAnchor=null;
  function closeAlbumOptions(restoreFocus=false) {
    albumOptions.hidden=true;
    if(restoreFocus)albumOptionAnchor?.focus({preventScroll:true});
    albumOptionAnchor=null;
    albumOptionTarget=null;
  }
  $('albums').addEventListener('contextmenu',event=>{
    const anchor=event.target.closest('[data-album]');
    const album=anchor&&albums.find(entry=>entry.key===anchor.dataset.album);
    if(!album||isFullOpen())return;
    event.preventDefault();closeTrackMenu();
    albumOptionTarget=album;albumOptionAnchor=anchor;albumOptions.hidden=false;
    const rect=event.clientX||event.clientY?{right:event.clientX,top:event.clientY,bottom:event.clientY}:anchor.getBoundingClientRect();
    positionAnchoredMenu(albumOptions,rect);
    $('album-option-play').focus({preventScroll:true});
  });
  window.addEventListener('scroll',()=>{if(!albumOptions.hidden)closeAlbumOptions();closeDownloadOptions();},{passive:true});
  window.addEventListener('resize',()=>{closeTrackMenu();closeAlbumOptions();closeDownloadOptions();});
  $('album-option-play').onclick=()=>{const target=albumOptionTarget;closeAlbumOptions();if(target)playAlbum(target);};
  $('album-option-download').onclick=()=>{
    const target=albumOptionTarget;closeAlbumOptions();
    if(target)confirmCollectionDownload(target.tracks,'专辑《'+target.title+'》');
  };
  let albumWarmup=0;
  function warmAlbumGrid() {
    if(nativeLibraryEnabled)return;
    const sequence=++albumWarmup;
    const prepare=()=>{
      // The hidden library has no intersection with the viewport: preparing its
      // retained nodes must not fetch artwork the user has not browsed.
      if(nativeLibraryEnabled||sequence!==albumWarmup||view!=='home')return;
      const allowed=new Set(filtered().map(t=>t.id));
      renderAlbumGrid(albums.filter(a=>a.tracks.some(t=>allowed.has(t.id))).sort(compareItems));
    };
    if('requestIdleCallback' in window)requestIdleCallback(prepare,{timeout:1200});
    else setTimeout(prepare,300);
  }
  function render() {
    closeTrackMenu();
    closeAlbumOptions();
    stashSongPage();
    if(view==='albums'&&!selected)$('songs').replaceChildren();
    document.body.classList.toggle('album-detail-open',view==='albums' && !!selected);
    $('songs')._tracks=null;$('songs')._songRows=null;
    nativeLibraryData=null;
    nativeVisibleAlbums=[];
    document.documentElement.classList.toggle('native-library-underlay',!!nativeLibraryPageKey());
    const settings=['settings','cacheSettings'].includes(view);
    document.documentElement.classList.toggle('native-settings-underlay',settings);
    const activeDownloads=view==='activeDownloads';
    const collection=!settings&&!activeDownloads&&!['home','playlists'].includes(view);
    $('music-home').hidden=view!=='home';$('playlist-home').hidden=view!=='playlists';$('settings-dialog').hidden=!settings;$('library').hidden=!collection;
    $('active-downloads').hidden=!activeDownloads;
    if(!activeDownloads)closeDownloadOptions();
    document.body.classList.toggle('music-home-open',view==='home');
    $('fav-count').textContent=appleMusic?appleMusic.favorites.length+'首':'—';
    if(!collection){$('songs').replaceChildren();if(settings)updateCacheStatus();if(activeDownloads)renderActiveDownloadQueue();renderCurrent();return;}
    const list = filtered();
    const matchingIds=selected?new Set(list.map(track=>track.id)):null;
    document.querySelectorAll('[data-view]').forEach(b => { b.classList.toggle('active', b.dataset.view === view); b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'); });
    const fixedView=view==='playlist'||view==='favorites';
    const downloadsView=view==='downloads';
    $('back-albums').hidden=!(selected || view==='albums'&&artistContext) || fixedView;
    $('reset-view-filters').hidden=false;
    $('reset-view-filters').disabled=!hasViewFilters();
    $('artist').disabled=!!artistContext;
    $('reset-view-filters').title=$('reset-view-filters').disabled?'当前没有搜索或筛选条件':'清空筛选';
    $('back-albums').innerHTML=icon('back')+(navigationDepth>0?'返回上一页':'返回专辑收藏');
    $('collection-search').hidden=downloadsView;
    $('collection-filters').hidden=!!selected||downloadsView;
    $('result-count').hidden=!!selected||downloadsView;
    $('downloaded-collection-actions').hidden=!downloadsView;
    const emptyTitle=$('empty').querySelector('h3');
    const albumGrid=view==='albums'&&!selected;
    emptyTitle.textContent=hasViewFilters()?'没有找到匹配项':albumGrid?'暂无专辑':'暂无歌曲';
    document.querySelectorAll('[data-playlist]').forEach(b=>{const active=view==='playlist'&&b.dataset.playlist===activePlaylist?.id;b.classList.toggle('active',active);b.setAttribute('aria-current',active?'page':'false');});
    updateSortControls();
    $('playlist-detail').hidden=!fixedView;
    if(downloadsView) {
      $('albums').hidden=true;$('songs').hidden=false;$('album-detail').hidden=true;$('view-title').textContent='已下载曲目';
      const loading=downloadsLoadState==='loading'||downloadsLoadState==='idle',failed=downloadsLoadState==='error';
      $('notice').hidden=!loading&&!failed;$('notice').textContent=failed?'无法读取已下载曲目，请重试。':'正在读取已下载曲目…';$('retry').hidden=!failed;
      const rows=tracks.filter(track=>downloadedSources.has(audioSource(track)));
      $('download-entire-library').disabled=!tracks.length;
      if(loading||failed){$('songs').replaceChildren();$('songs')._tracks=[];$('empty').hidden=true;$('result-count').textContent='';renderCurrent();return;}
      renderSongList(rows,false,true);$('result-count').textContent=rows.length+'首歌曲';
      emptyTitle.textContent='暂无下载';
      $('empty').hidden=rows.length>0;renderCurrent();return;
    }
    if(nativeCatalogReady){$('notice').hidden=true;$('retry').hidden=true;}
    if(fixedView) {
      $('albums').hidden=true;$('songs').hidden=false;$('album-detail').hidden=true;
      $('view-title').textContent=view==='favorites'?'我喜欢':activePlaylist.name;
      if(!appleMusic){$('playlist-detail').textContent=appleError?'Apple Music歌单加载失败，请刷新页面重试。':'正在读取Apple Music歌单…';$('songs').innerHTML='';$('songs')._tracks=[];$('result-count').textContent='';$('empty').hidden=true;renderCurrent();return;}
      const ids=view==='favorites'?appleMusic.favorites:activePlaylist.entries;
      const all=playlistTracks(ids),q=normalize($('search').value.trim()),ar=$('artist').value;
      const ordered=$('sort-primary').value==='default'?all:[...all].sort(compareItems);
      const rows=ordered.filter(t=>matchesArtist(t,ar)&&(!q||normalize(t.title+' '+t.artist+' '+t.album).includes(q)));
      const playable=rows.filter(canPlay);
      $('playlist-detail').innerHTML=`<p>${all.length}首歌曲</p><div class="playlist-play-actions collection-play-actions"><button id="play-playlist" class="primary" ${playable.length?'':'disabled'}>${icon('play')}<span>顺序播放</span></button><button id="shuffle-playlist" class="secondary" ${playable.length?'':'disabled'}>${icon('shuffle')}<span>随机播放</span></button><button id="download-playlist" class="secondary" ${all.some(canPlay)?'':'disabled'}>${icon('download')}<span>下载全部</span></button></div><small>更新于${esc(new Date(appleMusic.updatedAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}))}</small>`;
      $('play-playlist').onclick=()=>playAlbum({tracks:playable});
      $('shuffle-playlist').onclick=()=>playAlbum({tracks:playable},true);
      $('download-playlist').onclick=()=>confirmCollectionDownload(all,view==='favorites'?'歌单《我喜欢》':'歌单《'+activePlaylist.name+'》');
      renderSongList([...playable,...rows.filter(t=>!canPlay(t))],true);$('result-count').textContent=rows.length+'首歌曲';$('empty').hidden=rows.length>0;renderCurrent();return;
    }
    $('view-title').textContent = selected ? selected.title : view==='albums' && artistContext ? artistContext : ({albums:'专辑',songs:'全部歌曲'})[view];
    $('albums').hidden = view !== 'albums' || !!selected;
    $('songs').hidden = view === 'albums' && !selected;
    $('album-detail').hidden = !selected;
    if (selected && !nativeLibraryPageKey()) {
      $('album-detail').innerHTML = `<div class="detail-heading"><img src="${coverMarkupSource(selected.tracks[0].cover)}" data-cover-path="${esc(selected.tracks[0].cover)}" alt="${esc(selected.title)}封面"><div class="detail-copy"><h2>${esc(selected.title)}</h2><p class="detail-artist">${artistLinks(selected.artist,true)}</p><p class="detail-meta">${albumDetails(selected)}</p></div></div><div class="album-play-actions collection-play-actions"><button class="primary" id="play-selected">${icon('play')}<span>播放专辑</span></button><button class="secondary" id="download-selected">${icon('download')}<span>下载全部</span></button></div>`;
      hydrateCovers($('album-detail'));
      const visibleTracks=selected.tracks.filter(t=>matchingIds.has(t.id));
      $('play-selected').disabled=!visibleTracks.length;
      $('play-selected').onclick = () => playAlbum({tracks:visibleTracks});
      $('download-selected').onclick=()=>confirmCollectionDownload(selected.tracks,'专辑《'+selected.title+'》');
    } else if (selected) {
      $('album-detail').replaceChildren();
    }
    let shown;
    if (view === 'albums' && !selected) {
      const allowed = new Set(list.map(t => t.id));
      const visible = albums.filter(a => a.tracks.some(t => allowed.has(t.id)));
      visible.sort(compareItems);
      if(nativeLibraryPageKey())nativeVisibleAlbums=visible;
      else renderAlbumGrid(visible);
      $('result-count').textContent = visible.length + '张专辑'; shown = visible.length;
    } else {
      const rows = selected ? selected.tracks.filter(t=>matchingIds.has(t.id)) : [...list].sort(compareItems);
      renderSongList(rows);
      $('result-count').textContent = rows.length + '首歌曲'; shown = rows.length;
    }
    $('empty').hidden = shown > 0; renderCurrent();
  }
  function playAlbum(album,shuffle=false) {
    if(!album?.tracks.length)return;
    repeat=shuffle?'shuffle':'all';updateModeControls();
    const first=album.tracks[shuffle?Math.floor(Math.random()*album.tracks.length):0];
    playbackHistory=[];historyAnchors=[];historyCursor=-1;
    if(current?.id===first.id){pendingResumePosition={id:current.id,time:0};pausedPosition=null;if(audio.readyState>0)audio.currentTime=0;}
    play(first,[...album.tracks]);
  }
  function openAlbum(album) {
    if(!album || selected?.key===album.key)return;
    runMusicNavigation('push',()=>{
      beginNavigation();leaveFixedSort();view='albums';artistContext=null;selected=album;
      $('search').value='';$('artist').value='';render();finishNavigation();
    });
    $('back-albums').focus({preventScroll:true});
  }
  function renderCurrent() {
    updatePlaylistNavigation();
    document.body.classList.toggle('has-current-track',!!current);
    syncPlaybackState();
    updateFull();
    $('play').disabled=!current&&!($('songs')._tracks ?? filtered()).some(canPlay);
    const control=playbackControl();
    setIcon('play',control.icon); $('play').setAttribute('aria-label',control.label);
    updateLoadingIndicator();
    for(const id of ['now-like','full-like-mobile']){const button=$(id);button.disabled=false;button.title=FAVORITE_NOTICE;button.classList.add('favorite-locked');}
    syncFavoriteButtons();
    document.querySelectorAll('.track-row').forEach(el => el.classList.toggle('current', el.dataset.track === current?.id && el.dataset.queuedRepeat!=='true' && !audio.paused && !pendingTrackId));
    if (!$('queue-panel').hidden || !$('full-queue').hidden) renderQueue();
    document.querySelectorAll('.track-row[data-track] .track-no').forEach(button=>{
      const row=button.closest('.track-row');
      const number=row.dataset.track===current?.id&&row.dataset.queuedRepeat!=='true'?'♫':button.dataset.number||button.textContent;
      if(button.textContent!==number)button.textContent=number;
    });
    notifyNativeLibrary();
  }
  function queueEntryForRow(row, pendingOnly=false) {
    const list=row.closest('#queue-list,#full-queue-list'),items=list?._queueItems||[];
    const index=Number(row.dataset.queueKey?.split(':')[0]),item=items[index];
    if(!item||item.id!==row.dataset.track)return null;
    if(pendingOnly&&index<=items.findIndex(track=>track._queueCurrent))return null;
    const inserted=!!item._queueInserted;
    return {id:item.id,inserted,occurrence:items.slice(0,index).filter(track=>track.id===item.id&&!!track._queueInserted===inserted).length};
  }
  function queueTrackRow(track) {
    const title=esc(track.title),subtitle=esc([track.artist,track.album].filter(Boolean).join(' · '));
    return `<div class="track-row queue-track-row" data-track="${esc(track.id)}"><button type="button" class="queue-track" data-play="${esc(track.id)}">${trackCover(track)}<span class="queue-track-copy"><strong>${title}</strong><small>${subtitle}</small></span><span class="queue-track-state" hidden></span></button><button type="button" class="icon row-options queue-row-options" data-queue-more aria-label="${title}的更多选项" aria-haspopup="menu" aria-controls="track-more-menu" aria-expanded="false">${icon('more')}</button></div>`;
  }
  function updateQueueMarkers() {
    document.querySelectorAll('.music-queue .queue-clear').forEach(button=>{button.hidden=!nextUp.length;});
    for(const id of ['queue-list','full-queue-list'])$(id).querySelectorAll('.track-row[data-track]').forEach(row=>{
      const isCurrent=row.dataset.track===current?.id&&row.dataset.queuedRepeat!=='true';
      const inserted=row.dataset.queueInserted==='true';
      row.classList.toggle('queue-current',isCurrent);row.classList.toggle('queue-inserted',inserted);
      if(isCurrent)row.setAttribute('aria-current','true');else row.removeAttribute('aria-current');
      const state=row.querySelector('.queue-track-state');
      const label=isCurrent?'当前曲目':inserted?'插队待播':'';
      if(state.dataset.state!==label){
        state.dataset.state=label;state.hidden=!label;
        state.innerHTML=isCurrent?icon('waveform'):label;
        if(isCurrent){state.setAttribute('role','img');state.setAttribute('aria-label',label);}
        else{state.removeAttribute('role');state.removeAttribute('aria-label');}
      }
    });
  }
  function renderQueueWindow(list,force=false) {
    const items=list._queueItems||[],start=Math.min(Math.max(0,items.length-1),Math.max(0,Math.floor(list.scrollTop/72)-4));
    const end=Math.min(items.length,start+Math.ceil(list.clientHeight/72)+9);
    if(!force&&list._queueStart===start&&list._queueEnd===end)return;
    list._queueStart=start;list._queueEnd=end;
    if(!items.length){
      if(!list._queueEmpty){list.replaceChildren();const message=document.createElement('p');message.className='muted';message.textContent='播放一首歌曲后，队列会显示在这里。';list.append(message);}
      list._queueEmpty=true;list._queueTop=list._queueBottom=null;return;
    }
    list._queueEmpty=false;
    if(!list._queueTop){
      list.replaceChildren();list._queueTop=document.createElement('div');list._queueBottom=document.createElement('div');
      for(const spacer of [list._queueTop,list._queueBottom])spacer.setAttribute('aria-hidden','true');
      list.append(list._queueTop,list._queueBottom);
    }
    // Keep overlapping rows (and decoded images) attached while scrolling.
    const wanted=new Set(items.slice(start,end).map((t,i)=>(start+i)+':'+t.id));
    const existing=new Map();
    for(const row of list.querySelectorAll('.track-row[data-queue-key]')){
      if(wanted.has(row.dataset.queueKey))existing.set(row.dataset.queueKey,row);
      else {for(const img of row.querySelectorAll('img')){coverObserver?.unobserve(img);observedCovers.delete(img);}row.remove();}
    }
    let cursor=list._queueTop.nextSibling;
    for(let index=start;index<end;index++){
      const track=items[index],key=index+':'+track.id;
      let row=existing.get(key);
      if(!row){const template=document.createElement('template');template.innerHTML=queueTrackRow(track);row=template.content.firstElementChild;row.dataset.queueKey=key;}
      if(row!==cursor)list.insertBefore(row,cursor);
      cursor=row.nextSibling;
      row.dataset.queuedRepeat=String(!track._queueCurrent);row.dataset.queueInserted=String(!!track._queueInserted);
    }
    list._queueTop.style.height=start*72+'px';list._queueBottom.style.height=(items.length-end)*72+'px';
    hydrateCovers(list);updateQueueMarkers();
  }
  function renderQueue() {
    const targets=['queue-list','full-queue-list'].map($).filter(list=>!list.parentElement.hidden);
    if(!targets.length)return;
    const displayed=displayQueue(),signature=displayed.map(t=>t.id+':'+!!t._queueCurrent+':'+!!t._queueInserted).join('\n');
    for(const list of targets){
      if(list._queueSignature!==signature||queueSignature===''){
        list._queueItems=displayed;list._queueSignature=signature;renderQueueWindow(list,true);
      }else updateQueueMarkers();
    }
    queueSignature=signature;
  }
  function positionQueue(id) {
    const list=$(id),index=(list._queueItems||[]).findIndex(t=>t._queueCurrent);
    list.scrollTop=Math.max(0,index*72-(list.clientHeight-72)/2);renderQueueWindow(list);
  }
  function setQueueExpanded(panel, expanded) {
    panel.classList.toggle('queue-expanded',expanded);
    const handle=panel.querySelector('.queue-detent');
    handle.setAttribute('aria-label',(expanded?'收起':'展开')+'播放队列');
    handle.setAttribute('aria-expanded',String(expanded));
    if(!panel.hidden)renderQueueWindow(panel.lastElementChild);
  }
  function playQueueRow(row) {
    const entry=queueEntryForRow(row),track=get(entry?.id);
    if(!canPlay(track)||checkSleepTimer())return;
    if(entry.inserted){
      let seen=0;const at=nextUp.findIndex(id=>id===entry.id&&seen++===entry.occurrence);
      if(at<0)return;
      nextUp.splice(at,1);insertionAnchor=insertionAnchor||current?.id;
    }
    if(track.id===current?.id){audio.currentTime=0;pendingResumePosition=null;pausedPosition=null;}
    play(track,queue,false,false,entry.inserted,{newOccurrence:true});
  }
  for(const id of ['queue-list','full-queue-list'])$(id).addEventListener('scroll',()=>{
    const list=$(id);if(list._queueFrame)return;
    list._queueFrame=requestAnimationFrame(()=>{list._queueFrame=null;renderQueueWindow(list);});
  },{passive:true});
  window.addEventListener('resize',()=>{for(const id of ['queue-list','full-queue-list']){const list=$(id);if(!list.parentElement.hidden)renderQueueWindow(list);}});
  function installQueueControls(list) {
    const panel=list.parentElement;
    list.addEventListener('click',event=>{
      const row=event.target.closest('.queue-track-row');if(!row)return;
      const trigger=event.target.closest('[data-queue-more]');
      if(trigger){
        closeFullMore();
        openTrackMenu(trigger);
        return;
      }
      if(event.target.closest('.queue-track'))playQueueRow(row);
    });
    const handle=panel.querySelector('.queue-detent');
    let startY=null;
    handle.addEventListener('pointerdown',event=>{
      startY=event.clientY;
      try{handle.setPointerCapture(event.pointerId);}catch{}
    });
    handle.addEventListener('pointercancel',()=>{startY=null;});
    handle.addEventListener('pointerup',event=>{
      if(startY!==null&&Math.abs(event.clientY-startY)>24){
        setQueueExpanded(panel,event.clientY<startY);
        handle._blockClickUntil=performance.now()+500;
      }
      startY=null;
    });
    handle.onclick=()=>{
      if(performance.now()<(handle._blockClickUntil||0))return;
      setQueueExpanded(panel,!panel.classList.contains('queue-expanded'));
    };
    const clear=panel.querySelector('.queue-clear');
    clear.innerHTML=icon('trash');clear.onclick=clearInsertions;
  }
  for(const id of ['queue-list','full-queue-list'])installQueueControls($(id));
  function like() {
    if(showSystemMessage(FAVORITE_NOTICE))return;
    clearTimeout(favoriteNoticeTimer);
    placePlaybackFeedback();
    const notice=$('favorite-notice');notice.textContent=FAVORITE_NOTICE;notice.hidden=false;
    favoriteNoticeTimer=setTimeout(()=>{notice.hidden=true;favoriteNoticeTimer=null;},2500);
  }
  function setCurrent(t) {
    current = t; bindCover($('now-cover'),t.cover,true); $('now-title').textContent = t.title; $('now-artist').textContent = t.artist + ' · ' + t.album;
    sendAudioConfig();
    const position=savedPlaybackPosition();
    $('duration').textContent = time(t.duration); $('elapsed').textContent = time(position); $('seek').value = t.duration>0?position/t.duration*100:0; $('seek').disabled = !(t.duration>0);paintSeekProgress();
    if ('mediaSession' in navigator && 'MediaMetadata' in window) navigator.mediaSession.metadata = new MediaMetadata({title:t.title,artist:t.artist,album:t.album,artwork:[{src:picture(t)}]});
    syncPlaybackState(true);
    registerMediaActions();
    renderCurrent();
    if(typeof notifyNativePlayback==='function')notifyNativePlayback(true);
  }
  function preloadNext() {
    if(!preloadAllowed()||!audioBudget()||!current || pendingTrackId || audio.paused)return;
    const next=nextPreloadTrack();
    if(next && next.id!==current.id){
      const source=audioSource(next),owner=current.id;
      if(preparedAudio.has(source))return;
      const token=++prepareToken,generation=audioCacheGeneration;
      // Finish saving the playing song before allowing next-song network work.
      cacheAudio(audioSource(current)).then(async currentReady=>{
        if(!currentReady||token!==prepareToken||current?.id!==owner||generation!==audioCacheGeneration||audio.paused||!preloadAllowed())return;
        const ready=await cacheAudio(source);
        if(!ready||token!==prepareToken||current?.id!==owner||generation!==audioCacheGeneration)return;
        const blob=await cachedAudioUrl(source);
        if(!blob)return;
        if(token!==prepareToken||current?.id!==owner||generation!==audioCacheGeneration){URL.revokeObjectURL(blob);return;}
        for(const previous of preparedAudio.values())URL.revokeObjectURL(previous);
        preparedAudio.clear();preparedAudio.set(source,blob);
      });
    }
  }
  const playbackLog=(()=>{const events=read('playback-log',[]);let cleared=0;try{cleared=Number(window.RoyToolsMusicBridge?.getLogsClearedAt())||0;}catch{}return Array.isArray(events)?events.filter(e=>e&&typeof e.event==='string'&&Date.parse(e.at)>cleared&&Date.now()-Date.parse(e.at)<86400000).slice(-120):[];})();
  function tracePlayback(event,detail='') {
    playbackLog.push({at:new Date().toISOString(),version:APP_VERSION,event,detail,track:current?.id||null,title:current?.title||'',artist:current?.artist||'',position:audio.currentTime,duration:Number.isFinite(audio.duration)?audio.duration:null,ended:audio.ended,source:audio.currentSrc?.startsWith('blob:')?'blob':'network',paused:audio.paused,readyState:audio.readyState,networkState:audio.networkState,error:audio.error?.code||0,session:navigator.audioSession?(navigator.audioSession.state||'state-unexposed'):'unsupported',sessionType:navigator.audioSession?.type||null,seeking:!!audio.seeking,seekTarget:pendingResumePosition?.time??null,attempt:playToken,pauseReason:playbackFlow.pauseReason,clockConfirmed:!!playbackFlow.attempt?.confirmed,pending:pendingTrackId,blocked:playbackBlocked,hidden:document.hidden});
    while(playbackLog.length>120 || playbackLog.length && Date.now()-Date.parse(playbackLog[0].at)>86400000)playbackLog.shift();
    save('playback-log',playbackLog);
    nativeCall('onMusicLog',JSON.stringify(playbackLog[playbackLog.length-1]));
  }
  function clearPlaybackLogs(){playbackLog.length=0;save('playback-log',[]);}
  const playbackFlow={attempt:null,pauseReason:'initial'};
  function cancelPlaybackAttempt() {
    clearTimeout(playbackFlow.attempt?.timer);
    playbackFlow.attempt=null;
  }
  function armPlaybackWatchdog(attempt=playbackFlow.attempt) {
    if(!attempt||attempt.token!==playToken||playbackBlocked)return;
    clearTimeout(attempt.timer);
    attempt.timer=setTimeout(()=>{
      if(attempt!==playbackFlow.attempt||attempt.token!==playToken||playbackBlocked)return;
      if(finishPlaybackIfEnded('watchdog'))return;
      if(observePlaybackClock())return;
      tracePlayback('start-timeout',pendingResumePosition?'seek pending':'clock frozen');
      attempt.recover();
    },8000);
  }
  function rebasePlaybackClock() {
    const attempt=playbackFlow.attempt;
    if(!attempt||attempt.token!==playToken)return;
    attempt.baseline=audio.currentTime;
    // A discontinuity from seeking is not proof that playback has resumed.
    armPlaybackWatchdog(attempt);
  }
  function observePlaybackClock() {
    const attempt=playbackFlow.attempt;
    if(!attempt||attempt.token!==playToken||playbackBlocked||audio.paused||audio.seeking||pendingResumePosition||audio.readyState<3)return false;
    if(audio.currentTime<=attempt.baseline+.05)return false;
    clearTimeout(attempt.timer);
    attempt.recoveryUsed=false;attempt.waiting=false;
    if(playerStatusText===BUFFERING_STATUS)status('');
    if(!attempt.confirmed){
      attempt.confirmed=true;pendingTrackId=null;status('');clearPlaybackRecovery();
      tracePlayback('clock-progress');renderCurrent();preloadNext();
      if(typeof preloadNextLyrics==='function')preloadNextLyrics(current);
      if(audioBudget())cacheAudio(audioSource(current));
    }
    return true;
  }
  function resetShuffle(startId=null) {
    const ids=queue.map(t=>t.id).filter(id=>id!==startId);
    for(let i=ids.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[ids[i],ids[j]]=[ids[j],ids[i]];}
    shuffleOrder=startId&&queue.some(t=>t.id===startId)?[startId,...ids]:ids;
    shuffleCursor=shuffleOrder[0]===startId?0:-1;
  }
  function ensureShuffle() {
    const ids=new Set(queue.map(t=>t.id));
    if(shuffleOrder.length!==ids.size||new Set(shuffleOrder).size!==ids.size||shuffleOrder.some(id=>!ids.has(id)))resetShuffle(insertionAnchor||current?.id);
  }
  function selectShuffleTrack(id) {
    ensureShuffle();
    const at=shuffleOrder.indexOf(id);
    if(at>shuffleCursor){shuffleOrder.splice(at,1);shuffleOrder.splice(++shuffleCursor,0,id);}
  }
  function nextShuffleTrack() {
    ensureShuffle();
    if(shuffleCursor>=shuffleOrder.length-1){
      const last=current?.id;resetShuffle();
      if(shuffleOrder.length>1&&shuffleOrder[0]===last)[shuffleOrder[0],shuffleOrder[1]]=[shuffleOrder[1],shuffleOrder[0]];
    }
    return get(shuffleOrder[shuffleCursor+1]);
  }
  function clearQueueUndo() {
    clearTimeout(queueUndoTimer);queueUndoTimer=null;queueUndo=null;$('queue-undo').hidden=true;
  }
  function positionPlaybackFeedback() {
    if(!isFullOpen())return;
    const top=document.querySelector('.full-transport').getBoundingClientRect().top;
    document.documentElement.style.setProperty('--full-feedback-offset',Math.ceil(innerHeight-top)+'px');
  }
  function placePlaybackFeedback() {
    const host=isFullOpen()?$('full-player'):document.body;
    const stack=$('feedback-stack');
    if(stack.parentElement!==host)host.append(stack);
    positionPlaybackFeedback();
    for(const id of ['player-status','full-share-status','queue-undo','playback-recovery','favorite-notice'])if($(id).parentElement!==stack)stack.append($(id));
  }
  function rememberQueueUndo(before,message) {
    clearQueueUndo();queueUndo={before,after:[...nextUp]};
    placePlaybackFeedback();$('queue-undo-text').textContent=message;$('queue-undo').hidden=false;
    queueUndoTimer=setTimeout(clearQueueUndo,5000);
  }
  function queueChanged() {
    cancelPreload();releasePrepared();savePlaybackSession();renderQueue();
    if(current)preloadNextLyrics(current);
    notifyNativeLibrary();
  }
  function undoQueueChange() {
    if(!queueUndo)return;
    const snapshot=queueUndo;
    if(JSON.stringify(nextUp)!==JSON.stringify(snapshot.after)){clearQueueUndo();return;}
    nextUp=[...snapshot.before];clearQueueUndo();queueChanged();
  }
  function cancelInsertion(id) {
    const index=nextUp.indexOf(id);if(index<0)return;
    const before=[...nextUp];nextUp.splice(index,1);queueChanged();rememberQueueUndo(before,'已取消此次插队');
  }
  function removePending(entry) {
    if(!entry)return;
    const displayed=displayQueue(),at=displayed.findIndex(t=>t._queueCurrent);
    let occurrence=0;
    const index=displayed.findIndex(t=>t.id===entry.id&&!!t._queueInserted===entry.inserted&&occurrence++===entry.occurrence);
    if(index<=at||index<0||displayed[index]._queueCurrent)return;
    clearQueueUndo();
    if(entry.inserted){
      let seen=0;const pending=nextUp.findIndex(id=>id===entry.id&&seen++===entry.occurrence);
      if(pending<0)return;nextUp.splice(pending,1);
    }else{
      queue=queue.filter(t=>t.id!==entry.id);
      const position=shuffleOrder.indexOf(entry.id);
      if(position>=0){shuffleOrder.splice(position,1);if(position<=shuffleCursor)shuffleCursor--;}
      const keep=playbackHistory.map((id,i)=>i<=historyCursor||id!==entry.id);
      playbackHistory=playbackHistory.filter((_,i)=>keep[i]);historyAnchors=historyAnchors.filter((_,i)=>keep[i]);
    }
    queueChanged();showSystemMessage('已删除待播曲目');
  }
  function clearInsertions() {
    if(!nextUp.length)return;
    const before=[...nextUp];nextUp=[];queueChanged();rememberQueueUndo(before,'已清空待插队歌曲');
  }
  function paintBufferedProgress() {
    const progress=current?audioDownloadProgress.get(audioSource(current)):undefined;
    const gradient=progress>0
      ? 'linear-gradient(to right,var(--seek-buffered,#ffffff66) 0% '+(progress*100)+'%,transparent '+(progress*100)+'% 100%)'
      : loadedTrackId===current?.id?RoylylPlaybackFeedback.bufferGradient(audio.buffered,audio.duration):'none';
    for(const id of ['seek','full-seek'])$(id).style.setProperty('--seek-buffer-gradient',gradient);
  }
  function clearPlaybackRecovery() { $('playback-recovery').hidden=true; }
  function cancelPlaybackRecovery() { cancelPlaybackAttempt();playbackRetries.cancel();retryTicket=null;retryWaiting=false;clearPlaybackRecovery(); }
  function showPlaybackFailure(message) {
    cancelPlaybackAttempt();clearQueueUndo();retryWaiting=false;pendingTrackId=null;status(message);renderCurrent();placePlaybackFeedback();
    $('playback-recovery-text').textContent=navigator.onLine===false?'当前离线，未完整缓存':message.startsWith('请点击')?'请点击重试开始播放':'播放失败';$('playback-recovery').hidden=false;
  }
  function handlePlaybackFailure(error) {
    if(!current||playbackBlocked||lastFailureToken===playToken)return;
    cancelPlaybackAttempt();lastFailureToken=playToken;pendingTrackId=null;
    if(error?.name==='AbortError'||error?.code===1){status('');renderCurrent();return;}
    if(error?.name==='NotAllowedError'){showPlaybackFailure('请点击重试，允许浏览器开始播放。');return;}
    failedAudioSources.add(audioSource(current));
    const ticket=retryTicket;
    if(playbackRetries.retry(ticket,error,()=>{
      if(!playbackRetries.isCurrent(ticket)||playbackBlocked||current?.id!==ticket.trackId)return;
      retryWaiting=false;
      if(navigator.onLine===false){showPlaybackFailure('当前离线，这首歌曲尚未完整缓存。');return;}
      play(current,queue,true,true,!!insertionAnchor,{retryTicket:ticket});
    },{online:navigator.onLine!==false})){
      retryWaiting=true;pendingTrackId=current.id;status('加载失败，正在重试…');renderCurrent();return;
    }
    showPlaybackFailure(navigator.onLine===false?'当前离线，这首歌曲尚未完整缓存。':'音频仍无法加载，请重试或跳过此曲。');
  }
  function savedPlaybackPosition() {
    if(pendingResumePosition?.id===current?.id)return pendingResumePosition.time;
    return loadedTrackId===current?.id && Number.isFinite(audio.currentTime)?audio.currentTime:0;
  }
  function savePlaybackSession() {
    if(!current)return;
    const state={id:current.id,time:savedPlaybackPosition(),queue:queue.map(t=>t.id),repeat,nextUp:[...nextUp],insertionAnchor,history:playbackHistory.slice(-200),historyAnchors:historyAnchors.slice(-200),shuffleOrder:[...shuffleOrder],shuffleCursor,historyCursor:Math.max(-1,historyCursor-Math.max(0,playbackHistory.length-200))};
    save('playback',state);save('last',{id:state.id,time:state.time});
  }
  function restorePlaybackSession() {
    const state=read('playback',null)||read('last',{}),track=get(state?.id);
    if(!canPlay(track))return;
    const resolve=ids=>Array.isArray(ids)?ids.map(get).filter(canPlay):[];
    queue=[...new Map(resolve(state.queue).map(t=>[t.id,t])).values()];
    if(!queue.length)queue=albums.find(a=>a.tracks.some(t=>t.id===track.id))?.tracks.filter(canPlay)||[track];
    if(!state.insertionAnchor&&!queue.some(t=>t.id===track.id))queue.unshift(track);
    repeat=['all','shuffle','one'].includes(state.repeat)?state.repeat:'all';
    nextUp=resolve(state.nextUp).map(t=>t.id);
    insertionAnchor=queue.some(t=>t.id===state.insertionAnchor)?state.insertionAnchor:null;
    playbackHistory=resolve(state.history).map(t=>t.id);
    historyCursor=Number.isInteger(state.historyCursor)&&state.historyCursor>=0&&state.historyCursor<playbackHistory.length?state.historyCursor:playbackHistory.length-1;
    if(playbackHistory[historyCursor]!==track.id){playbackHistory=[track.id];historyCursor=0;}
    historyAnchors=playbackHistory.map((id,index)=>queue.some(t=>t.id===state.historyAnchors?.[index])?state.historyAnchors[index]:null);
    if(insertionAnchor)historyAnchors[historyCursor]=insertionAnchor;
    shuffleOrder=Array.isArray(state.shuffleOrder)?state.shuffleOrder.filter(id=>queue.some(t=>t.id===id)):[];
    shuffleCursor=Number.isInteger(state.shuffleCursor)&&state.shuffleCursor>=-1&&state.shuffleCursor<shuffleOrder.length?state.shuffleCursor:-1;
    if(repeat==='shuffle')ensureShuffle();
    const position=Number.isFinite(state.time)?Math.max(0,state.time):0;
    pendingResumePosition={id:track.id,time:position};pausedPosition={id:track.id,time:position};
    setCurrent(track);
  }
  function paintSeekProgress() {
    for(const id of ['seek','full-seek']){
      const input=$(id),percent=Math.max(0,Math.min(100,Number(input.value)||0));
      input.style?.setProperty('--seek-progress',percent+'%');
    }
  }
  function renderPlaybackProgress() {
    if(seekDrag||pendingResumePosition)return;
    $('elapsed').textContent=time(audio.currentTime); $('full-elapsed').textContent=time(audio.currentTime); $('full-seek').value=Number.isFinite(audio.duration)&&audio.duration>0?audio.currentTime/audio.duration*100:0; if(Number.isFinite(audio.duration)&&audio.duration>0)$('seek').value=audio.currentTime/audio.duration*100;paintSeekProgress();
    updateLyricPosition();
    for(const id of ['seek','full-seek']){$(id).setAttribute('aria-valuetext',time(audio.currentTime)+' / '+time(Number.isFinite(audio.duration)?audio.duration:current?.duration));}
  }
  function playbackDuration() {
    return loadedTrackId===current?.id&&Number.isFinite(audio.duration)&&audio.duration>0
      ? audio.duration : Number(current?.duration)||0;
  }
  let seekDrag=false;
  let completedAudioRequest=null;
  async function useCompletedAudio() {
    if(!current||localAudioUrl||completedAudioRequest||loadedTrackId!==current.id)return;
    const id=current.id,source=audioSource(current),token=playToken;
    completedAudioRequest=source;
    try {
      const blob=await cachedAudioUrl(source);
      if(!blob)return;
      if(token!==playToken||current?.id!==id||localAudioUrl){URL.revokeObjectURL(blob);return;}
      const position=savedPlaybackPosition(),resume=!audio.paused;
      localAudioUrl=blob;
      pendingResumePosition={id,time:position};
      if(resume){
        await play(current,queue,true,true,!!insertionAnchor,{forceReload:true});
      } else {
        audio.src=blob;
        audio.load();
      }
    } finally {completedAudioRequest=null;}
  }
  function seekPlayback(position,fast=false) {
    if(!current||!Number.isFinite(position))return;
    const duration=loadedTrackId===current.id&&Number.isFinite(audio.duration)?audio.duration:current.duration;
    const targetTime=Math.max(0,Number.isFinite(duration)&&duration>0?Math.min(position,duration):position);
    pendingResumePosition={id:current.id,time:targetTime,fast};
    $('elapsed').textContent=$('full-elapsed').textContent=time(targetTime);
    if(audio.paused||playbackBlocked)pausedPosition={id:current.id,time:targetTime};
    restorePlaybackPosition();useCompletedAudio();rebasePlaybackClock();
    tracePlayback('seek-request','target='+targetTime+(pendingResumePosition?' pending':' completed'));
    savePlaybackSession();updateLyricPosition(true);syncPlaybackState();
  }
  function completePlaybackSeek() {
    const target=pendingResumePosition;
    if(!target||target.id!==current?.id||loadedTrackId!==target.id||audio.seeking)return false;
    // Background delivery can lag behind the actual seek completion. Accept
    // the small amount the native clock could have advanced in that time.
    const elapsed=Math.max(0,performance.now()-(target.appliedAt??performance.now()))/1000;
    const forwardTolerance=audio.paused||!target.nativeSeek ? 1 : elapsed*(audio.playbackRate||1)+1;
    if(!target.applied||audio.currentTime<target.time-1||audio.currentTime>target.time+forwardTolerance)return false;
    pendingResumePosition=null;
    if(audio.paused||playbackBlocked)pausedPosition={id:target.id,time:audio.currentTime};
    tracePlayback('seek-completed','target='+target.time);
    rebasePlaybackClock();savePlaybackSession();
    return true;
  }
  function restorePlaybackPosition() {
    const target=pendingResumePosition;
    if(!target||target.id!==current?.id||loadedTrackId!==target.id||!Number.isFinite(audio.duration)||audio.readyState<1)return;
    target.time=Math.max(0,Math.min(target.time,audio.duration));
    // HAVE_METADATA does not imply a seekable range. WebKit may silently drop
    // a currentTime assignment here, without ever emitting seeked.
    if(audio.seekable){
      let available=false;
      for(let i=0;i<audio.seekable.length;i++)if(target.time>=audio.seekable.start(i)-.01&&target.time<=audio.seekable.end(i)+.01){available=true;break;}
      if(!available)return;
    }
    if(target.applied&&audio.seeking)return;
    if(completePlaybackSeek())return;
    try {
      const fast=target.fast;target.fast=false;target.appliedAt=performance.now();
      if(fast&&typeof audio.fastSeek==='function')audio.fastSeek(target.time);
      else audio.currentTime=target.time;
      target.applied=true;target.nativeSeek=!!audio.seeking;
      // Real asynchronous seeks remain pending; no-op seeks can finish now.
      completePlaybackSeek();
    } catch { target.applied=false; }
  }
  function displayQueue() {
    if(!current)return queue;
    if(repeat==='shuffle'){
      ensureShuffle();
      if(queue.length>1&&historyCursor===playbackHistory.length-1&&shuffleCursor>=shuffleOrder.length-1)nextShuffleTrack();
      const past=playbackHistory.slice(0,historyCursor+1).map(get).filter(canPlay).map((t,index)=>({...t,_queueCurrent:index===historyCursor}));
      if(!past.length)past.push({...current,_queueCurrent:true});
      const inserted=nextUp.map(get).filter(canPlay).map(t=>({...t,_queueInserted:true}));
      const future=playbackHistory.slice(historyCursor+1).map(get).filter(canPlay);
      return [...past,...inserted,...future,...shuffleOrder.slice(shuffleCursor+1).map(get).filter(canPlay)];
    }
    const anchor=insertionAnchor||current.id;
    const list=queue.map(t=>({...t,_queueCurrent:!insertionAnchor&&t.id===current.id}));
    const inserted=nextUp.map(get).filter(canPlay).map(t=>({...t,_queueInserted:true}));
    if(insertionAnchor)inserted.unshift({...current,_queueCurrent:true});
    list.splice(Math.max(0,list.findIndex(t=>t.id===anchor)+1),0,...inserted);
    return list;
  }
  function nextPreloadTrack() {
    if(nextUp.length)return get(nextUp[0]);
    if(!current||queue.length<2)return null;
    if(repeat==='shuffle'){
      if(historyCursor<playbackHistory.length-1)return get(playbackHistory[historyCursor+1]);
      return nextShuffleTrack();
    }
    if(repeat!=='all')return null;
    return queue[(queue.findIndex(t=>t.id===(insertionAnchor||current.id))+1)%queue.length];
  }
  function addNext(t) {
    if(!canPlay(t))return;
    const before=[...nextUp];
    if(!current){queue=[t,...queue.filter(item=>item.id!==t.id)];setCurrent(t);queueChanged();return;}
    nextUp.push(t.id);
    queueChanged();rememberQueueUndo(before,'已添加到下一首：'+t.title);
    if(current){const owner=current.id;cachedAudioUrl(audioSource(current)).then(blob=>{if(blob){URL.revokeObjectURL(blob);if(current?.id===owner)preloadNext();}});}
  }
  function playbackControl() {
    if(retryWaiting&&!playbackBlocked)return {icon:'pause',label:'取消重试',system:'paused'};
    if(playbackBlocked||audio.error||audio.ended)return {icon:'play',label:'播放',system:current?'paused':'none'};
    if(pendingTrackId||playbackFlow.attempt&&!playbackFlow.attempt.confirmed)return {icon:'pause',label:'取消加载',system:'paused'};
    if(playbackFlow.attempt?.waiting&&!audio.seeking)return {icon:'pause',label:'暂停',system:'paused'};
    if(!audio.paused&&!audio.seeking&&audio.readyState<3)return {icon:'pause',label:'暂停',system:current?'paused':'none'};
    return {icon:audio.paused?'play':'pause',label:audio.paused?'播放':'暂停',system:current?(audio.paused?'paused':'playing'):'none'};
  }
  function syncPlaybackState(forcePosition=false) {
    if(typeof notifyNativePlayback==='function')notifyNativePlayback(forcePosition);
    if(!('mediaSession' in navigator))return;
    const state=playbackControl().system;
    try{if(navigator.mediaSession.playbackState!==state)navigator.mediaSession.playbackState=state;}catch{}
    // Let the native scrubber own its position until the seek completes.
    // Repeated position/state writes during seeking can reset that interaction.
    if(audio.seeking||typeof navigator.mediaSession.setPositionState!=='function')return;
    // The system advances this clock itself. Rewriting the same running
    // timeline on every timeupdate can fight a drag in the native scrubber.
    const duration=loadedTrackId===current?.id&&Number.isFinite(audio.duration)?audio.duration:current?.duration;
    if(Number.isFinite(duration)&&duration>0){
      const now=performance.now(),rate=audio.playbackRate||1,position=Math.max(0,Math.min(savedPlaybackPosition(),duration));
      const previous=syncPlaybackState.position;
      const expected=previous?previous.position+(previous.state==='playing'?(now-previous.at)/1000*previous.rate:0):0;
      if(forcePosition||!previous||previous.id!==current.id||previous.duration!==duration||previous.rate!==rate||previous.state!==state||Math.abs(position-expected)>(state==='playing'?1:.02)){
        try{
          navigator.mediaSession.setPositionState?.({duration,playbackRate:rate,position});
          syncPlaybackState.position={id:current.id,duration,rate,position,state,at:now};
        }catch{}
      }
    }
  }
  function finishPlaybackIfEnded(reason) {
    if(!current||loadedTrackId!==current.id||playbackBlocked||audio.error||audio.seeking||pendingResumePosition||!queue.length)return false;
    // Use the media clock, never the catalog's rounded duration or a wall timer.
    // A late ended event from the old source must not skip the new recording.
    const atEnd=Number.isFinite(audio.duration)&&audio.duration>0&&audio.currentTime>=audio.duration;
    if(!audio.ended&&!atEnd)return false;
    tracePlayback('track-finished',reason);
    advance(1,true);
    return true;
  }
  function pausePlayback(reason='user') {
    playbackFlow.pauseReason=reason;
    tracePlayback('pause-request',reason);
    playbackBlocked=true;cancelPlaybackRecovery();
    rememberPausedPosition();
    ++playToken;pendingTrackId=null;audio.pause();status('');renderCurrent();
    syncPlaybackState();
  }
  function resumePlayback() {
    tracePlayback('system-play');
    // A system play action is explicit intent, not a play/pause toggle. Do not
    // let an interrupted or unresolved play promise block this new attempt.
    return resumeCurrentPlayback();
  }
  function resumeCurrentPlayback() {
    if(!current)return;
    // Explicit play at the end means continuing the queue, including inserts.
    if(!audio.seeking&&!pendingResumePosition&&loadedTrackId===current.id&&(audio.ended||(Number.isFinite(audio.duration)&&audio.duration>0&&audio.currentTime>=audio.duration))){
      playbackBlocked=false;
      return advance(1,true);
    }
    // Even after another app interrupts, first resume the existing resource.
    // Reloading immediately discards a usable native buffer and can require a
    // background network request. The clock watchdog owns bounded recovery.
    return play(current,queue,true,true,!!insertionAnchor);
  }
  function handleSessionChange() {
    tracePlayback('session-statechange');
    if(navigator.audioSession?.state==='interrupted')pausePlayback('interrupted');
  }
  function togglePlayback() {
    if(!audio.paused||pendingTrackId||retryWaiting){pausePlayback();return;}
    if(current)return resumeCurrentPlayback();
    const visible=$('songs')._tracks??filtered();
    if(visible[0])return play(visible[0],visible);
  }
  function rememberPausedPosition() {
    if(current&&loadedTrackId===current.id&&Number.isFinite(audio.currentTime)) {
      pausedPosition={id:current.id,time:savedPlaybackPosition()};
      savePlaybackSession();
    }
  }
  function handleAudioStart() {
    if(checkSleepTimer())return false;
    if(!playbackBlocked)return true;
    // A late browser restart must not undo an interruption or explicit pause.
    audio.pause();
    if(!pendingResumePosition&&pausedPosition?.id===current?.id&&loadedTrackId===current?.id)pendingResumePosition={...pausedPosition};
    restorePlaybackPosition();
    pendingTrackId=null;status('');renderCurrent();
    syncPlaybackState();
    return false;
  }
  function handleAudioPause(event) {
    tracePlayback('audio-pause');
    // A queued pause created before the newest play request cannot revoke it.
    if(pendingTrackId && event?.timeStamp>0 && event.timeStamp<playbackRequestedAt){tracePlayback('stale-pause-ignored');return;}
    if(!audio.paused)return; // Ignore a queued pause after playback has resumed.
    if(finishPlaybackIfEnded('pause'))return;
    // Internal source replacement may be awaiting cache lookup; it is not an
    // interruption of the currently loaded recording.
    if(current&&loadedTrackId===current.id&&audio.getAttribute('src')&&!audio.error) {
      cancelPlaybackRecovery();
      if(!audio.ended){
        if(!playbackBlocked)playbackFlow.pauseReason='native-pause';
        playbackBlocked=true;rememberPausedPosition();
      }
      ++playToken;pendingTrackId=null;
      if(playerStatusText===BUFFERING_STATUS)status('');
    }
    renderCurrent();
    syncPlaybackState();
  }
  async function play(t, list = queue, fromHistory = false, immediate = false, inserted = false, options = {}) {
    if(checkSleepTimer())return;
    if (!canPlay(t)) return;
    if(options.retryTicket&&!playbackRetries.isCurrent(options.retryTicket))return;
    retryTicket=options.retryTicket||playbackRetries.begin(t.id,audioSource(t));retryWaiting=false;clearPlaybackRecovery();
    cancelPlaybackAttempt();playbackFlow.pauseReason=null;playbackBlocked=false;
    if (!persistenceRequested && navigator.storage?.persist) { persistenceRequested = true; navigator.storage.persist().then(updateCacheStatus).catch(()=>{}); }
    const token=++playToken;playbackRequestedAt=performance.now();
    tracePlayback('play-request','target='+t.id);
    try { if(navigator.audioSession)navigator.audioSession.type='playback'; } catch {}
    const newQueue=list!==queue;
    if(newQueue){nextUp=[];insertionAnchor=null;clearQueueUndo();shuffleOrder=[];shuffleCursor=-1;}
    if(!inserted&&current?.id!==t.id)insertionAnchor=null;
    if(list?.length)queue=list.filter(canPlay);

    if(!inserted&&!queue.some(x=>x.id===t.id))queue=[t];
    if(newQueue&&repeat==='shuffle')resetShuffle(t.id);
    if(repeat==='shuffle'&&!inserted&&!fromHistory)selectShuffleTrack(t.id);
    if(!fromHistory&&(newQueue||options.newOccurrence||playbackHistory[historyCursor]!==t.id)){
      // Inserting while browsing history preserves the already-played forward path.
      if(inserted){playbackHistory.splice(historyCursor+1,0,t.id);historyAnchors.splice(historyCursor+1,0,insertionAnchor);historyCursor++;}
      else {playbackHistory=playbackHistory.slice(0,historyCursor+1);historyAnchors=historyAnchors.slice(0,historyCursor+1);playbackHistory.push(t.id);historyAnchors.push(null);historyCursor=playbackHistory.length-1;}
      const excess=Math.max(0,playbackHistory.length-200);
      if(excess){playbackHistory.splice(0,excess);historyAnchors.splice(0,excess);historyCursor-=excess;}
    }
    const source=audioSource(t),recover=failedAudioSources.has(source)&&navigator.onLine!==false;
    cancelPreload(source);

    let refreshCurrent=false;
    if(options.forceReload || recover || loadedTrackId!==t.id || !audio.getAttribute('src') || audio.error){
      const position=current?.id===t.id?savedPlaybackPosition():0;
      const reusableBlob=!recover&&loadedTrackId===t.id?localAudioUrl:null;
      pendingResumePosition=position>0?{id:t.id,time:position}:null;
      if(current?.id!==t.id)pausedPosition=null;
      pendingTrackId=t.id;loadedTrackId=null;fallbackCachedId=null;
      // Reach native play before rendering/metadata work on a background task.
      current=t;refreshCurrent=true;
      // Background transitions must reach play() in the same ended/media-session task.
      let cached=reusableBlob||preparedAudio.get(source)||null;preparedAudio.delete(source);releasePrepared();
      if(recover&&cached){URL.revokeObjectURL(cached);cached=null;}
      // The audio worker can serve offline files directly. Waiting for a page
      // Cache API callback first can stall a hidden Android WebView before play().
      const backgroundAndroid=!!window.RoyToolsMusicBridge&&document.hidden;
      if(!recover&&!cached&&!navigator.serviceWorker?.controller&&(backgroundAndroid||!immediate)){
        audio.pause();setCurrent(t);status(BUFFERING_STATUS);renderCurrent();
        const generation=audioCacheGeneration;
        cached=await (backgroundAndroid?cachedAudioUrlBefore(source,750):cachedAudioUrl(source));
        if(generation!==audioCacheGeneration&&cached){URL.revokeObjectURL(cached);cached=null;}
      }
      if(token!==playToken){if(cached)URL.revokeObjectURL(cached);return;}
      const previousUrl=localAudioUrl;localAudioUrl=cached;
      audio.preload='auto';
      audio.src=recover?source+'&recovery='+Date.now()+'-'+token:cached||source;loadedTrackId=t.id;
      // Explicitly start source selection before play in the same native task.
      // Leaving this to a later browser task can stall a locked-screen handoff.
      audio.load();
      tracePlayback('source-load',cached?'prepared-blob':'url');
      if(previousUrl&&previousUrl!==localAudioUrl)URL.revokeObjectURL(previousUrl);
    }
    pendingTrackId=t.id;
    let attempt;
    const recoverStart=()=>{
      if(token!==playToken||playbackBlocked||current?.id!==t.id)return;
      if(navigator.audioSession?.state==='interrupted'){pausePlayback('interrupted');return;}
      if(attempt?attempt.recoveryUsed:options.recoveryAttempt){pausePlayback('recovery-failed');showPlaybackFailure('播放未能恢复，请重试或跳过此曲。');return;}
      tracePlayback('start-recovery','reload once, preserve position');
      return play(t,queue,true,true,!!insertionAnchor,{forceReload:true,recoveryAttempt:true,retryTicket});
    };
    try {
      restorePlaybackPosition();
      // Source replacement queues pause events. Record intent after replacement
      // so those events cannot cancel the new source's start.
      playbackRequestedAt=performance.now();
      attempt={token,id:t.id,baseline:audio.currentTime,confirmed:false,waiting:false,recoveryUsed:!!options.recoveryAttempt,recover:recoverStart,timer:null};
      playbackFlow.attempt=attempt;
      const started=audio.play();
      tracePlayback('native-play-called');
      armPlaybackWatchdog(attempt);
      if(refreshCurrent)setCurrent(t);
      // A separate full-body consumer keeps loading even when HTMLAudio throttles
      // its own read-ahead. This never delays the user-initiated play() call.
      if(audioBudget()&&!recover)cacheAudio(source);
      paintBufferedProgress();status(BUFFERING_STATUS);renderCurrent();
      await started;
      // A resolved play promise is not proof that the media clock is moving.
      // Keep the bounded watchdog until it can observe actual progress.
      tracePlayback('play-resolved',token===playToken?'current':'superseded');
      if(token!==playToken)return;
      failedAudioSources.delete(source);restorePlaybackPosition();observePlaybackClock();savePlaybackSession();renderCurrent();syncPlaybackState();
    } catch(error) {
      if(token===playToken)cancelPlaybackAttempt();
      tracePlayback('play-rejected',(token===playToken?'current':'superseded')+' target='+t.id+' '+error.name+': '+error.message);
      if(token!==playToken)return;
      if(error.name==='AbortError'&&!playbackBlocked)return recoverStart();
      handlePlaybackFailure(error);
    }
  }
  function canSkipPrevious() {
    return !!current&&queue.length>0&&(repeat!=='shuffle'||historyCursor>0);
  }
  function advance(direction, ended = false) {
    if(checkSleepTimer()||ended&&playbackBlocked||!queue.length||direction<0&&!canSkipPrevious())return;
    clearQueueUndo();
    const start=(track,fromHistory=false,inserted=false)=>{
      if(!canPlay(track))return;
      if(track.id===current?.id){audio.currentTime=0;pendingResumePosition=null;pausedPosition=null;}
      play(track,queue,fromHistory,true,inserted,{newOccurrence:true});
    };
    if(repeat==='shuffle'&&direction<0){
      historyCursor--;insertionAnchor=historyAnchors[historyCursor]||null;
      start(get(playbackHistory[historyCursor]),true,!!insertionAnchor);return;
    }
    if(direction>0&&nextUp.length){
      const next=get(nextUp.shift());
      if(canPlay(next)){insertionAnchor=insertionAnchor||current?.id;start(next,false,true);return;}
    }
    if(repeat==='shuffle'&&direction>0&&historyCursor<playbackHistory.length-1){
      historyCursor++;insertionAnchor=historyAnchors[historyCursor]||null;start(get(playbackHistory[historyCursor]),true,!!insertionAnchor);return;
    }
    if(insertionAnchor&&direction>0){
      const anchor=insertionAnchor;insertionAnchor=null;
      start(repeat==='shuffle'?nextShuffleTrack():queue[(queue.findIndex(t=>t.id===anchor)+1)%queue.length]);return;
    }
    if(ended&&repeat==='one'){audio.currentTime=0;play(current,queue,true,true);return;}
    if(repeat==='shuffle'){start(nextShuffleTrack());return;}
    const index=queue.findIndex(t=>t.id===current?.id);start(queue[(index+direction+queue.length)%queue.length]);
  }
  function previousTrack() { advance(-1); }
  const modeLabels = {all:'列表循环',shuffle:'随机播放',one:'单曲循环'};
  function updateModeControls() {
    for(const id of ['prev','full-prev'])$(id).disabled=!canSkipPrevious();
    const glyph = repeat === 'shuffle' ? 'shuffle' : repeat === 'one' ? 'one' : 'repeat';
    for (const id of ['repeat','full-repeat']) {
      setIcon(id,glyph);
      $(id).classList.toggle('on',repeat!=='all');
      $(id).setAttribute('aria-label','播放模式：'+modeLabels[repeat]);
      $(id).setAttribute('title','播放模式：'+modeLabels[repeat]);
      $(id).setAttribute('aria-pressed',String(repeat!=='all'));
    }
  }
  $('playlist-location').innerHTML=icon('locate');
  $('playlist-locate').onclick=()=>playlistLocation('playlist-current');
  $('playlist-to-top').onclick=()=>playlistLocation('playlist-top');
  $('download-entire-library').onclick=()=>confirmCollectionDownload(tracks,'全部曲库');
  $('play').onclick = togglePlayback;
  $('prev').onclick = previousTrack;
  $('next').onclick = () => advance(1);
  $('repeat').onclick = () => { repeat=({all:'shuffle',shuffle:'one',one:'all'})[repeat];if(repeat==='shuffle')resetShuffle(insertionAnchor||current?.id);cancelPreload();releasePrepared();renderQueue();savePlaybackSession();updateModeControls();syncPlaybackState();if(current){preloadNextLyrics(current);cachedAudioUrl(audioSource(current)).then(blob=>{if(blob){URL.revokeObjectURL(blob);preloadNext();}});} };
  $('undo-queue-change').onclick=undoQueueChange;
  $('retry-playback').onclick=()=>current&&play(current,queue,true,true,!!insertionAnchor);
  $('skip-playback').onclick=()=>advance(1);
  $('remove-pending').onclick=()=>{const entry=moreQueueEntry;closeTrackMenu();removePending(entry);};
  $('delete-downloaded-track').onclick=()=>{
    const id=moreTrackId,trigger=moreButton;
    closeTrackMenu(true);
    if(trigger)deleteDownloadedTrack(id,trigger);
  };
  $('cancel-insertion').onclick=()=>{const entry=moreQueueEntry,id=$('cancel-insertion').dataset.cancelInsertion;closeTrackMenu();if(entry?.inserted)removePending(entry);else cancelInsertion(id);};
  for(const id of ['clear-insertions','full-clear-insertions'])$(id).onclick=()=>{closeTrackMenu();closeFullMore();clearInsertions();};
  $('now-like').onclick = () => like();
  for(const id of ['seek','full-seek']){
    const input=$(id);
    input.addEventListener('pointerdown',()=>{seekDrag=true;});
    input.addEventListener('input',()=>{
      seekDrag=true;
      const position=Number(input.value)/100*playbackDuration();
      $('elapsed').textContent=$('full-elapsed').textContent=time(position);
      input.setAttribute('aria-valuetext',time(position)+' / '+time(playbackDuration()));
      paintSeekProgress();
    });
    input.addEventListener('change',()=>{
      seekDrag=false;
      seekPlayback(Number(input.value)/100*playbackDuration());
    });
    input.addEventListener('pointercancel',()=>{seekDrag=false;});
  }
  window.addEventListener('pointerup',()=>{seekDrag=false;});
  audio.addEventListener('durationchange',()=>{updateFull();$('seek').disabled=playbackDuration()<=0;restorePlaybackPosition();});
  const mobileVolume = matchMedia('(max-width:700px)');
  function placeLikeButton() {
    if (mobileVolume.matches) document.querySelector('.now').append($('now-like'));
    else $('next').after($('now-like'));
  }
  placeLikeButton();
  mobileVolume.addEventListener('change',()=>{placeLikeButton();queueSignature='';if(tracks.length)render();});
  const savedVolume = read('volume',1);
  const desktopVolume = typeof savedVolume === 'number' && Number.isFinite(savedVolume) && savedVolume >= 0 && savedVolume <= 1 ? savedVolume : 1;
  $('volume').value = String(desktopVolume);
  function applyVolume() { audio.volume = mobileVolume.matches ? 1 : Number($('volume').value); }
  applyVolume();
  mobileVolume.addEventListener('change',applyVolume);
  $('volume').oninput = () => { if (mobileVolume.matches) return; const value=Number($('volume').value); audio.volume=value; save('volume',value); };
  let queueBackdropTimer;
  function toggleQueue(open,immediate=false) {
    const panel=$('queue-panel'),backdrop=$('queue-backdrop');
    if(open===!panel.hidden&&(!immediate||backdrop.hidden))return;
    clearTimeout(queueBackdropTimer);
    closeTrackMenu();setQueueExpanded(panel,false);
    panel.hidden=!open;
    if(!open&&!immediate&&document.documentElement.matches('.native-embedded.native-settings-underlay')&&
       !matchMedia('(prefers-reduced-motion: reduce)').matches){
      queueBackdropTimer=setTimeout(()=>{backdrop.hidden=true;},200);
    }else backdrop.hidden=!open;
    for(const id of ['queue-toggle','mobile-queue-toggle'])$(id).setAttribute('aria-expanded',String(open));
    if(open){renderQueue();$('close-queue').focus({preventScroll:true});positionQueue('queue-list');}
    else $('mobile-queue-toggle').focus({preventScroll:true});
  }
  for(const id of ['queue-toggle','mobile-queue-toggle'])$(id).onclick = () => toggleQueue($('queue-panel').hidden);
  $('close-queue').onclick=()=>toggleQueue(false);
  $('content').addEventListener('click',e=> {
    const albumPlay=e.target.closest('[data-album-play]');
    const playlist=e.target.closest('[data-playlist]');if(playlist){showPlaylist(playlist.dataset.playlist);return;}
    if(albumPlay){playAlbum(albums.find(a=>a.key===albumPlay.dataset.albumPlay));return;}
    const album=e.target.closest('[data-album]'), button=e.target.closest('[data-play]'), heart=e.target.closest('[data-like]');
    if(album) openAlbum(albums.find(a=>a.key===album.dataset.album));
    if(button) play($('songs')._tracks?.find(t=>t.id===button.dataset.play)||get(button.dataset.play),$('songs')._tracks);
    if(heart) like(heart.dataset.like);
  });
  document.addEventListener('click',e=>{
    const nextButton=e.target.closest('[data-next]');
    if(nextButton){addNext(get(nextButton.dataset.next));closeTrackMenu();return;}
    const row=e.target.closest('.track-row[data-track]');
    if(row?.classList.contains('queue-track-row'))return;
    if(matchMedia('(max-width:700px)').matches && row && !e.target.closest('button,a,input,select')){
      play(get(row.dataset.track),$('songs')._tracks);return;
    }
    const artistChoice=e.target.closest('[data-view-artists]');
    if(artistChoice){const choices=artistChoice.nextElementSibling;choices.hidden=!choices.hidden;artistChoice.setAttribute('aria-expanded',String(!choices.hidden));if(!moreMenu.hidden)positionTrackMenu();return;}
    const artistLink=e.target.closest('[data-artist-link]'), albumLink=e.target.closest('[data-track-album]');
    if(artistLink || albumLink){
      const album=albumLink && albums.find(a=>a.key===get(albumLink.dataset.trackAlbum)?.albumKey);
      if(albumLink && !album)return;
      const navigate=()=>{
        if(!$('queue-backdrop').hidden)toggleQueue(false,true);
        closeTrackMenu();closeFullMore();
        if(album)openAlbum(album);else openArtist(artistLink.dataset.artistLink);
      };
      if(isFullOpen())navigateFromPlayer(navigate);else navigate();
      return;
    }
    const button=e.target.closest('[data-more]');
    if (button) { openTrackMenu(button); return; }
    if (e.target.closest('#share-track')) { const track=get(moreTrackId); closeTrackMenu(); shareTrack(track); return; }
    if (!moreMenu.hidden) closeTrackMenu();
  });
  document.addEventListener('dblclick',e=>{
    if(matchMedia('(max-width:700px)').matches)return;
    const row=e.target.closest('.track-row[data-track]');
    if(!row||row.classList.contains('queue-track-row')||e.target.closest('button,a,input,select'))return;
    play(get(row.dataset.track),$('songs')._tracks);
  });
  let rowGesture=null;
  function clearRowPress(){rowGesture?.row.classList.remove('is-pressed');}
  function cancelRowPress(){if(rowGesture){rowGesture.moved=true;clearRowPress();}}
  // A detached/background WebView may lose focus before receiving pointerup.
  // Clear the visual press and suppress any delayed click from that gesture.
  window.addEventListener('blur',cancelRowPress);
  window.addEventListener('pagehide',cancelRowPress);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelRowPress();});
  document.addEventListener('pointerdown',e=>{
    clearRowPress();rowGesture=null;
    if(e.pointerType!=='touch'&&e.pointerType!=='pen')return;
    const row=e.target.closest('.track-row[data-track],.nav-item');
    if(!row)return;
    rowGesture={row,id:e.pointerId,x:e.clientX,y:e.clientY,moved:e.isPrimary===false,at:performance.now()};
    const independentControl=e.target.closest('button:not([data-play]),a,input,select');
    if(!rowGesture.moved&&(!independentControl||independentControl===row))row.classList.add('is-pressed');
  },{passive:true});
  document.addEventListener('pointermove',e=>{
    if(!rowGesture||e.pointerId!==rowGesture.id)return;
    if(Math.hypot(e.clientX-rowGesture.x,e.clientY-rowGesture.y)>8){rowGesture.moved=true;clearRowPress();}
  },{passive:true});
  document.addEventListener('pointerup',e=>{
    if(!rowGesture||e.pointerId!==rowGesture.id)return;
    if(Math.hypot(e.clientX-rowGesture.x,e.clientY-rowGesture.y)>8)rowGesture.moved=true;
    clearRowPress();
  },{passive:true});
  document.addEventListener('pointercancel',e=>{if(rowGesture&&e.pointerId===rowGesture.id){rowGesture.moved=true;clearRowPress();}},{passive:true});
  window.addEventListener('scroll',()=>{if(rowGesture){rowGesture.moved=true;clearRowPress();}}, {capture:true,passive:true});
  document.addEventListener('click',e=>{
    if(!rowGesture||e.detail===0)return;
    const gesture=rowGesture;rowGesture=null;
    if(gesture.moved&&performance.now()-gesture.at<1500&&e.target.closest('.track-row,.nav-item')===gesture.row){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  moreMenu.addEventListener('keydown',event=>{
    const items=[...moreMenu.querySelectorAll('button:not(:disabled)')].filter(button=>!button.closest('[hidden]')),index=items.indexOf(document.activeElement);
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();items[(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();}
    if(event.key==='Tab')closeTrackMenu(true);
  });
  window.addEventListener('scroll',event=>{if(!moreMenu.hidden && !(event.target instanceof Node && moreMenu.contains(event.target)))closeTrackMenu();},true);
  document.querySelector('.brand')?.addEventListener('click',event=>{if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;event.preventDefault();document.querySelector('[data-view="albums"]').click();});
  document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{
    if(view===b.dataset.view&&!selected&&!$('search').value&&!$('artist').value)return;
    runMusicNavigation('push',()=>{
      beginNavigation();
      if(b.dataset.view==='favorites')enterFixedSort();else leaveFixedSort();
      view=b.dataset.view;selected=null;activePlaylist=null;artistContext=null;$('search').value='';$('artist').value='';render();finishNavigation();
    });
  });
  $('back-albums').onclick=()=>{if(navigationDepth>0){runMusicNavigation('pop',()=>popNavigation());return;}selected=null;artistContext=null;$('artist').value='';$('search').value='';render();rememberNavigation();$('view-title').scrollIntoView({block:'start',behavior:'smooth'});};
  $('fixed-playlists').onclick=e=>{const b=e.target.closest('[data-playlist]');if(b)showPlaylist(b.dataset.playlist);};
  let searchTimer;
  $('search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{render();rememberNavigation();},120);};
  $('artist').onchange=()=>{render();rememberNavigation();};
  $('reset-view-filters').onclick=()=>{clearTimeout(searchTimer);$('search').value='';$('artist').value=artistContext||'';render();rememberNavigation();$('search').focus({preventScroll:true});};
  for(const id of ['sort-primary','sort-secondary','sort-direction'])$(id).onchange=()=>{render();rememberNavigation();};
  updateSortControls();
  document.addEventListener('keydown',e=> {
    if($('sleep-dialog').open||$('audio-info-dialog').open)return;
    if(e.key==='Escape'&&!moreMenu.hidden){e.preventDefault();e.stopPropagation();closeTrackMenu(true);return;}
    if(e.key==='Escape'&&!albumOptions.hidden){e.preventDefault();e.stopPropagation();closeAlbumOptions(true);return;}
    if(e.key==='Escape'&&!downloadOptions.hidden){e.preventDefault();e.stopPropagation();closeDownloadOptions(true);return;}
    if(e.key==='Escape'&&!$('full-queue').hidden){e.preventDefault();e.stopPropagation();toggleFullQueue(false);return;}
    else if(e.key==='Escape'&&!$('queue-panel').hidden)toggleQueue(false);
    if(/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName)||e.target.isContentEditable)return;
    if(view==='settings')return;
    if(e.key==='/'&&isFullOpen())return;
    if(e.key==='/'){e.preventDefault();$('search').focus();}
    if(e.code==='Space'){e.preventDefault();$('play').click();}
  });
  audio.addEventListener('loadedmetadata',()=>{tracePlayback('loadedmetadata');paintBufferedProgress();restorePlaybackPosition();$('seek').disabled=!Number.isFinite(audio.duration);$('duration').textContent=time(audio.duration);updateFull();registerMediaActions();syncPlaybackState();});
  for(const name of ['loadstart','stalled'])audio.addEventListener(name,()=>{tracePlayback(name);syncPlaybackState();});
  audio.addEventListener('timeupdate',()=>{
    if(checkSleepTimer())return;
    restorePlaybackPosition();observePlaybackClock();
    if(finishPlaybackIfEnded('timeupdate'))return;
    if(!document.hidden)renderPlaybackProgress();
    if(current&&Date.now()-lastSaved>5000){savePlaybackSession();lastSaved=Date.now();}
    syncPlaybackState();
  });
  audio.addEventListener('play',()=>{if(!handleAudioStart())return;renderCurrent();registerMediaActions();});
  audio.addEventListener('waiting',()=>{tracePlayback('audio-waiting');if(!audio.paused){if(playbackFlow.attempt)playbackFlow.attempt.waiting=true;status(BUFFERING_STATUS);rebasePlaybackClock();}syncPlaybackState();});
  audio.addEventListener('pause',handleAudioPause);
  audio.addEventListener('playing',()=>{
    tracePlayback('audio-playing');
    if(!handleAudioStart())return;
    if(audio.paused)return;
    restorePlaybackPosition();observePlaybackClock();renderCurrent();
    syncPlaybackState();
  });
  // AudioSession is optional. Never auto-resume on 'active': that could fight
  // another app or undo the user's pause. The next system play acts directly.
  navigator.audioSession?.addEventListener('statechange',handleSessionChange);
  audio.addEventListener('error',()=>{if(audio.getAttribute('src')&&loadedTrackId===current?.id)handlePlaybackFailure(audio.error);});
  for(const name of ['loadeddata','canplay'])audio.addEventListener(name,()=>{restorePlaybackPosition();syncPlaybackState();});
  audio.addEventListener('progress',()=>{
    restorePlaybackPosition();paintBufferedProgress();
    if(navigator.serviceWorker?.controller || !current || !Number.isFinite(audio.duration))return;
    for(let i=0;i<audio.buffered.length;i++)if(audio.buffered.start(i)===0 && audio.buffered.end(i)>=audio.duration-.1){
      const id=current.id;if(fallbackCachedId===id)return;fallbackCachedId=id;
      cacheAudio(audioSource(current)).then(ok=>{if(ok&&current?.id===id)preloadNext();});break;
    }
  });
  let fallbackCachedId=null;
  audio.addEventListener('ended',()=>{tracePlayback('audio-ended');finishPlaybackIfEnded('ended');});
  function registerMediaActions() {
    if (!navigator.mediaSession?.setActionHandler) return;
    const handlers = {
      seekbackward: null, seekforward: null,
      play: resumePlayback,
      pause: () => {tracePlayback('system-pause');pausePlayback('system');},
      previoustrack: () => {tracePlayback('system-previous');advance(-1);},
      nexttrack: () => {tracePlayback('system-next');advance(1);},
      seekto: e => {tracePlayback('system-seek','target='+e.seekTime+' fast='+!!e.fastSeek);seekPlayback(e.seekTime,e.fastSeek===true);}
    };
    for (const [name, handler] of Object.entries(handlers)) {
      try { navigator.mediaSession.setActionHandler(name, handler); }
      catch(error) {
        registerMediaActions.unsupported??=new Set();
        if(!registerMediaActions.unsupported.has(name)){registerMediaActions.unsupported.add(name);tracePlayback('system-action-unavailable',name+': '+error.name);}
      }
    }
  }
  window.addEventListener('pagehide',()=>{saveMusicPage();savePlaybackSession();tracePlayback('pagehide');});
  document.addEventListener('visibilitychange',()=>{checkSleepTimer();if(!document.hidden)reportShellVersion();else savePlaybackSession();tracePlayback('visibilitychange');if(current){registerMediaActions();if(navigator.audioSession?.state==='interrupted')handleSessionChange();else if(playbackBlocked)handleAudioStart();else if(!finishPlaybackIfEnded('visibility')&&audio.paused&&!pendingTrackId)handleAudioPause();}if(!document.hidden&&current){renderPlaybackProgress();loadLyrics(current);updateLyricPosition(true);}});
  const full = $('full-player');
  function isFullOpen() { return Boolean(full.open || full.classList.contains('dialog-fallback-open')); }
  function updateFull() {
    $('open-full').disabled = !current; $('quality').disabled = !current;
    if (!current) return;
    const stored = audioProperties[current.id];
    const p = current.audioProperties || (stored?.src === current.src ? stored : {});
    const format = String(p.codec || current.format || '未知').toUpperCase();
    const rate = p.sampleRate ? (p.sampleRate / 1000) + 'kHz' : '未记录';
    const bitrate = p.bitRate ? Math.round(p.bitRate / 1000) + 'kbps' : '未记录';
    const lossy = /MP3|AAC|OPUS|VORBIS/.test(format);
    const depth = lossy ? '不适用（有损编码）' : p.bitDepth ? p.bitDepth + 'bit' : '未记录';
    $('quality').textContent = [format,bitrate,rate].join(' · ');
    $('quality').title = '格式：'+format+'；码率：'+bitrate+'；采样率：'+rate+(!lossy && p.bitDepth ? '；量化位深：'+depth : '');
    bindCover($('full-cover'),current.cover,true); $('full-title').textContent = current.title;
    setMarkup('full-artist',artistLinks(current.artist,true));
    $('full-cover').dataset.trackAlbum=current.id;
    $('full-album').textContent=current.album;
    $('full-album').hidden=!current.album;
    $('full-album').disabled=!current.albumKey;
    $('full-album').dataset.trackAlbum=current.id;
    $('full-audio-details').hidden=!Object.keys(p).length&&!current.format;
    const details=[['格式',format],['码率',p.bitRate?bitrate:'未记录'],['采样率',p.sampleRate?rate:'未记录'],...(!lossy&&p.bitDepth?[['量化位深',depth]]:[]),['声道',p.channels===2?'双声道':p.channels===1?'单声道':p.channels?String(p.channels):'未记录'],['文件大小',p.fileSize?formatBytes(p.fileSize):'未记录']];
    setMarkup('audio-details',details.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join(''));
    renderSleepTimer();
    const control=playbackControl();
    setIcon('full-play',control.icon); $('full-play').setAttribute('aria-label',control.label);
    updateLoadingIndicator();
    updateModeControls();
    const duration=loadedTrackId===current.id&&Number.isFinite(audio.duration)?audio.duration:current.duration;
    $('full-duration').textContent=time(duration);
    $('full-seek').disabled=playbackDuration()<=0;
    if(!seekDrag)$('full-seek').value=duration>0?savedPlaybackPosition()/duration*100:0;paintSeekProgress();
    $('full-elapsed').textContent=time(savedPlaybackPosition());
    loadLyrics(current);
    notifyNativePlayer();
  }
  function openFull(fromHistory=false) {
    if(!current)return;
    if(fromHistory)showFull(true);
    else if(playerOriginDepth!==null)runMusicNavigation('pop',()=>popNavigation(navigationDepth-playerOriginDepth));
    else if(!isFullOpen())runMusicNavigation('present',()=>showFull(false));
  }
  function showFull(fromHistory) {
    updateFull();
    if(!$('queue-backdrop').hidden)toggleQueue(false,true);closeTrackMenu();
    if(!isFullOpen()){
      if(!fromHistory)rememberNavigation();
      fullPageScroll=fromHistory?history.state?.[navigationKey]?.scroll??scrollY:scrollY;
      if(typeof full.showModal==='function')full.showModal();
      else {full.classList.add('dialog-fallback-open');document.body.classList.add('full-open');}
      if(!fromHistory)rememberNavigation();
    }
    document.body.classList.add('full-open');placePlaybackFeedback();
    notifyNativePlayer();
    if(!window.RoyToolsMusicBridge&&full.requestFullscreen&&!document.fullscreenElement)full.requestFullscreen().catch(()=>{});
    requestAnimationFrame(() => scrollActiveLyric(false));
  }
  function hideFull() {
    closeFullMore();
    for(const id of ['sleep-dialog','audio-info-dialog'])if($(id).open)$(id).close();
    toggleFullQueue(false);
    const wasOpen=isFullOpen()||document.body.classList.contains('full-open');
    if(isFullOpen()&&typeof full.close==='function')full.close();
    full.classList.remove('dialog-fallback-open');document.body.classList.remove('full-open');closeTrackMenu();
    if(document.fullscreenElement===full)document.exitFullscreen().catch(()=>{});
    if(wasOpen)$('open-full').focus({preventScroll:true});
    fullPageScroll=null;placePlaybackFeedback();
    notifyNativePlayer();
  }
  function closeFull() {
    runMusicNavigation('dismiss',()=>{
      if(navigationReady&&history.state?.[navigationKey]?.full)popNavigation();
      else hideFull();
    });
  }
  function navigateFromPlayer(navigate) {
    runMusicNavigation('push',()=>{
      rememberNavigation();
      playerSource=musicRoute();
      hideFull();openingPlayerDestination=true;playerOriginDepth=navigationDepth;
      try{navigate();}
      finally{openingPlayerDestination=false;}
      // Even the same album is a separate destination in this stack.
      if(history.state?.[navigationKey]?.full){render();finishNavigation();}
    });
  }
  function toggleFullQueue(open) {
    const panel=$('full-queue'),wasOpen=!panel.hidden;
    if(open===wasOpen)return;
    closeTrackMenu();setQueueExpanded(panel,false);
    panel.hidden=!open;$('full-queue-backdrop').hidden=!open;
    $('full-queue-toggle').setAttribute('aria-expanded',String(open));
    if(open){renderQueue();$('full-queue-close').focus({preventScroll:true});positionQueue('full-queue-list');}
    else $('full-queue-toggle').focus({preventScroll:true});
  }
  $('full-queue-toggle').onclick=()=>toggleFullQueue($('full-queue').hidden);
  function setFullView(view) {
    const shell=full.querySelector('.full-shell');
    if(shell.dataset.mobileView===view)return;
    const info=shell.querySelector('.full-info');
    if(view==='lyrics')$('full-lyrics').before(info);
    else shell.querySelector('.full-transport').prepend(info);
    shell.dataset.mobileView=view;
    $('full-cover-tab').classList.toggle('is-active',view==='cover');
    $('full-lyrics-tab').classList.toggle('is-active',view==='lyrics');
    $('full-cover-tab').setAttribute('aria-selected',String(view==='cover'));
    $('full-lyrics-tab').setAttribute('aria-selected',String(view==='lyrics'));
    if(view==='lyrics')updateLyricPosition(true);
    if(isFullOpen())saveMusicPage();
    notifyNativePlayer();
  }
  $('full-cover-tab').onclick=()=>setFullView('cover');
  $('full-lyrics-tab').onclick=()=>setFullView('lyrics');
  function formatSleepTime(ms) {
    const seconds=Math.max(0,Math.ceil(ms/1000));
    return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
  }
  function renderSleepTimer() {
    const active=sleepDeadline>0,text=active?formatSleepTime(sleepDeadline-Date.now()):'';
    $('full-more').classList.toggle('on',active);
    $('sleep-active').hidden=!active;
    $('sleep-current').textContent=text;
    notifyNativePlayer();
  }
  function checkSleepTimer() {
    if(!sleepDeadline)return false;
    if(Date.now()<sleepDeadline)return false;
    sleepDeadline=0;save('sleep-deadline',0);clearTimeout(sleepTick);sleepTick=null;
    pausePlayback();renderSleepTimer();status('定时已结束，播放已暂停。');
    return true;
  }
  function tickSleepTimer() {
    clearTimeout(sleepTick);sleepTick=null;
    checkSleepTimer();renderSleepTimer();
    if(sleepDeadline)sleepTick=setTimeout(tickSleepTimer,Math.min(1000,Math.max(1,sleepDeadline-Date.now())));
  }
  function setSleepTimer(minutes) {
    if(!Number.isInteger(minutes)||minutes<1||minutes>1440)return false;
    sleepDeadline=Date.now()+minutes*60000;save('sleep-deadline',sleepDeadline);tickSleepTimer();
    $('sleep-dialog').close();return true;
  }
  function closeFullMore(restoreFocus=false) {
    $('full-more-menu').hidden=true;$('full-more').setAttribute('aria-expanded','false');
    if(restoreFocus)$('full-more').focus({preventScroll:true});
  }
  function toggleFullMore(){
    if(!$('full-queue').hidden||$('sleep-dialog').open||$('audio-info-dialog').open)return;
    const open=$('full-more-menu').hidden;
    closeTrackMenu();$('full-more-menu').hidden=!open;$('full-more').setAttribute('aria-expanded',String(open));
    if(open){
      $('full-menu-album').dataset.trackAlbum=current?.id||'';$('full-menu-album').disabled=!current?.albumKey;
      $('full-download-action').disabled=!canPlay(current);
      artistMenu(current,$('full-menu-artists'));$('full-clear-insertions').hidden=!nextUp.length;
      ($('full-audio-details').hidden?$('full-share-action'):$('full-audio-details')).focus({preventScroll:true});
    }
  }
  $('full-more').onclick=toggleFullMore;
  $('full-more-menu').addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeFullMore(true);}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();const items=[...$('full-more-menu').querySelectorAll('button:not(:disabled)')].filter(button=>!button.closest('[hidden]')),index=items.indexOf(document.activeElement);items[(index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();}
    if(e.key==='Tab')closeFullMore();
  });
  document.addEventListener('click',e=>{if(!e.target.closest('#full-more,#full-more-menu'))closeFullMore();});
  $('full-download-action').onclick=()=>{
    const track=current;
    closeFullMore();
    if(canPlay(track))return downloadAll([track],'歌曲《'+track.title+'》');
  };
  $('full-audio-details').onclick=()=>{closeFullMore();$('audio-info-dialog').showModal();};
  $('close-audio-info').onclick=()=>$('audio-info-dialog').close();
  function setSleepInputError(invalid) {
    $('sleep-error').hidden=!invalid;
    if(invalid)$('sleep-minutes').setAttribute('aria-invalid','true');
    else $('sleep-minutes').removeAttribute('aria-invalid');
  }
  $('open-sleep-timer').onclick=()=>{closeFullMore();setSleepInputError(false);renderSleepTimer();$('sleep-dialog').showModal();};
  $('close-sleep-timer').onclick=()=>$('sleep-dialog').close();
  for(const id of ['audio-info-dialog','sleep-dialog']){
    const sheet=$(id);
    sheet.addEventListener('cancel',event=>event.stopPropagation());
    sheet.addEventListener('click',event=>{
      if(event.target!==sheet)return;
      const {left,right,top,bottom}=sheet.getBoundingClientRect();
      if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom)sheet.close();
    });
    sheet.addEventListener('close',()=>{if(isFullOpen())$('full-more').focus({preventScroll:true});});
  }
  document.querySelectorAll('[data-sleep-minutes]').forEach(button=>button.onclick=()=>setSleepTimer(Number(button.dataset.sleepMinutes)));
  $('sleep-minutes').oninput=()=>setSleepInputError(false);
  $('sleep-custom-form').onsubmit=event=>{
    event.preventDefault();
    if(setSleepTimer($('sleep-minutes').valueAsNumber))return;
    setSleepInputError(true);$('sleep-minutes').focus({preventScroll:true});
  };
  $('cancel-sleep-timer').onclick=()=>{sleepDeadline=0;save('sleep-deadline',0);tickSleepTimer();$('sleep-dialog').close();};
  tickSleepTimer();
  let shareNoticeTimer;
  $('full-share-action').onclick=async()=>{
    closeFullMore();
    if(!current)return;
    const button=$('full-share-action'),notice=$('full-share-status');placePlaybackFeedback();
    button.disabled=true;notice.hidden=true;clearTimeout(shareNoticeTimer);
    try{await shareTrack(current,message=>{if(showSystemMessage(message))return;notice.textContent=message;notice.hidden=false;shareNoticeTimer=setTimeout(()=>{notice.hidden=true;},4000);});}
    finally{button.disabled=false;}
  };
  $('full-queue-close').onclick=()=>toggleFullQueue(false);
  full.addEventListener('cancel',event=>{event.preventDefault();closeFull();});
  full.addEventListener('close',()=>{if(!isFullOpen()&&document.body.classList.contains('full-open'))closeFull();});
  $('open-full-copy').onclick=()=>openFull();
  $('open-full').onclick=()=>openFull(); $('quality').onclick=()=>openFull(); $('close-full').onclick=()=>closeFull();
  function installMiniPlayerSwipe() {
    const now=document.querySelector('.player .now'),reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
    let gesture=null,blockClickUntil=0;
    const isSwipeTarget=target=>{
      if(target?.closest?.('.player .now')!==now)return false;
      const control=target.closest('button,a,input,select');
      return !control||control.id==='open-full'||control.id==='open-full-copy';
    };
    const reset=(block=false)=>{
      const previous=gesture;gesture=null;
      if(block)blockClickUntil=performance.now()+650;
      now.classList.remove('is-swiping');now.style.removeProperty('--mini-swipe-x');
      if(previous&&now.hasPointerCapture?.(previous.id))now.releasePointerCapture(previous.id);
    };
    document.addEventListener('pointerdown',event=>{
      if(gesture&&event.pointerId!==gesture.id){reset(true);return;}
      if(!current||isFullOpen()||event.isPrimary===false||event.button!==0||!isSwipeTarget(event.target))return;
      blockClickUntil=0;
      gesture={id:event.pointerId,x:event.clientX,y:event.clientY,track:current.id,horizontal:false};
    },{passive:true});
    document.addEventListener('pointermove',event=>{
      if(!gesture||event.pointerId!==gesture.id)return;
      if(!current||gesture.track!==current.id||isFullOpen()||event.isPrimary===false){reset(true);return;}
      const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
      if(!gesture.horizontal){
        if(Math.abs(dy)>10&&Math.abs(dy)>=Math.abs(dx)){reset(true);return;}
        if(Math.abs(dx)<12||Math.abs(dx)<Math.abs(dy)*1.35)return;
        gesture.horizontal=true;
        try{now.setPointerCapture(event.pointerId);}catch{}
      }
      if(event.cancelable)event.preventDefault();
      if(!reducedMotion.matches){
        now.classList.add('is-swiping');now.style.setProperty('--mini-swipe-x',Math.max(-24,Math.min(24,dx*.3))+'px');
      }
    },{passive:false});
    document.addEventListener('pointerup',event=>{
      if(!gesture||event.pointerId!==gesture.id)return;
      const finished=gesture,dx=event.clientX-finished.x,dy=event.clientY-finished.y;
      const threshold=Math.max(48,Math.min(72,now.clientWidth*.22));
      reset(finished.horizontal);
      if(finished.horizontal&&Math.abs(dx)>=threshold&&Math.abs(dx)>Math.abs(dy)*1.5&&
          current?.id===finished.track&&!isFullOpen()){
        tracePlayback('mini-player-swipe',dx<0?'next':'previous');nativeCall('haptic','click');advance(dx<0?1:-1);
      }
    },{passive:true});
    now.addEventListener('pointercancel',event=>{
      if(gesture&&event.pointerId===gesture.id)reset(true);
    },{passive:true});
    // Capturing on this parent releases the touched child button's implicit capture.
    // That bubbling event is a transfer, not a canceled drag.
    now.addEventListener('lostpointercapture',event=>{
      if(event.target===now&&gesture&&event.pointerId===gesture.id)reset(true);
    },{passive:true});
    document.addEventListener('pointercancel',event=>{if(gesture&&event.pointerId===gesture.id)reset(true);},{passive:true});
    now.addEventListener('pointerleave',event=>{if(gesture&&event.pointerId===gesture.id&&!gesture.horizontal)reset(true);},{passive:true});
    window.addEventListener('blur',()=>reset(!!gesture));
    window.addEventListener('pagehide',()=>reset(!!gesture));
    document.addEventListener('visibilitychange',()=>{if(document.hidden)reset(!!gesture);});
    // Capture before button handlers and the shared click haptic: a completed drag must not open the player.
    document.addEventListener('click',event=>{
      if(event.detail!==0&&performance.now()<blockClickUntil&&isSwipeTarget(event.target)){event.preventDefault();event.stopImmediatePropagation();}
    },true);
  }
  installMiniPlayerSwipe();
  for(const [button,target] of [['full-play','play'],['full-prev','prev'],['full-next','next'],['full-like-mobile','now-like'],['full-repeat','repeat']])$(button).onclick=()=>$(target).click();

  let catalogVersion='',catalogStatus='尚未检查曲库更新',catalogChecking=false,catalogCheckPromise=null,catalogLoadPromise=null;
  const catalogSync=RoylylCatalogSync.create({fallbackUrl:'./data/catalog.json?v='+APP_VERSION,sharePagesUrl:'./data/share-pages.json?v='+APP_VERSION,onState:state=>{
    catalogStatus=state.message;catalogChecking=state.checking;
    notifyNativeSettings(true);
  }});
  function applyCatalog(catalog) {
    const data=catalog.tracks;appleMusic=catalog.appleMusic;audioProperties=catalog.audioProperties||{};
    coverRevisions.clear();
    for(const track of data)if(track.coverRevision)coverRevisions.set(track.cover,String(track.coverRevision));
    tracks=data.filter(t=>t&&typeof t.id==='string'&&typeof t.title==='string'&&safePath(t.src)&&/\.mp3$/i.test(t.src)&&safePath(t.cover)).map(t=>({...t,year:Number(t.albumYear ?? t.src.match(/\/(\d{4}) - /)?.[1])||0}));
    trackIndex.clear();for(const track of tracks)trackIndex.set(track.id,track);
    if(!tracks.length)throw Error('索引里暂时没有可播放的MP3');
    // Album ownership is independent of guest performers on individual songs.
    const releaseKey=t=>t.src.split('/')[0]+'/'+t.year+'/'+normalize(t.album).trim().replace(/\s+/g,' ')+'/'+(t.releaseEdition||'');
    const owners=new Map();
    for(const t of tracks){
      const [category,owner,edition]=t.src.split('/'), release=releaseKey(t);
      if(artistNames(owner).length===1){if(!owners.has(release))owners.set(release,new Set());owners.get(release).add(owner);}
    }
    const grouped=new Map();
    for(const t of tracks){
      const [category,owner,edition]=t.src.split('/');
      const candidates=[...(owners.get(releaseKey(t))||[])].filter(name=>artistNames(owner).includes(name));
      t.albumArtist=t.albumArtist||(candidates.length===1?candidates[0]:owner);
      const key=category+'/'+t.albumArtist+'/'+releaseKey(t);
      t.albumKey=key;
      if(!grouped.has(key))grouped.set(key,{key,title:t.album,artist:t.albumArtist,year:t.year,tracks:[]});
      grouped.get(key).tracks.push(t);
    }
    albums=[...grouped.values()];albums.forEach(a=>a.tracks.sort((a,b)=>a.discNumber-b.discNumber||a.trackNumber-b.trackNumber));
    $('artist').innerHTML='<option value="">全部歌手</option>'+[...new Set(tracks.flatMap(t=>[t.albumArtist,...artistNames(t.artist)]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN')).map(a=>`<option>${esc(a)}</option>`).join('');
    if(appleMusic)applyAppleMusic();
    catalogVersion=catalog.version;
  }
  function refreshCatalog(catalog) {
    const albumKey=selected?.key,playlistId=activePlaylist?.id,artist=$('artist').value,scroll=window.scrollY;
    applyCatalog(catalog);
    selected=albumKey?albums.find(album=>album.key===albumKey)||null:null;
    if(albumKey&&!selected)view='albums';
    activePlaylist=playlistId?appleMusic.playlists.find(playlist=>playlist.id===playlistId)||null:null;
    if(view==='playlist'&&!activePlaylist)view='playlists';
    $('artist').value=[...$('artist').options].some(option=>option.value===artist)?artist:'';
    // Keep the audio source, playback position and queue while replacing library metadata.
    const updated=current&&get(current.id);
    if(updated)current={...current,title:updated.title,artist:updated.artist,album:updated.album,cover:updated.cover,albumKey:updated.albumKey};
    closeTrackMenu();closeFullMore();render();
    if(current){
      bindCover($('now-cover'),current.cover,true);
      $('now-title').textContent=current.title;$('now-artist').textContent=current.artist+' · '+current.album;
    }
    window.scrollTo({top:scroll,behavior:'instant'});
    notifyNativeNavigation();notifyNativePlayback(true);notifyNativeSettings(true);
    warmAlbumGrid();
  }
  async function checkCatalogUpdates() {
    if(!catalogCheckPromise)catalogCheckPromise=(async()=>{
      await catalogLoadPromise;
      const result=await catalogSync.check();
      if(result.catalog){
        if(!nativeCatalogReady)await load();
        else if(result.catalog.version!==catalogVersion)refreshCatalog(result.catalog);
      }
      return result;
    })().finally(()=>{catalogCheckPromise=null;});
    const result=await catalogCheckPromise;
    showSystemMessage(result.message+(result.status==='updated'?'，版本'+result.version:''));
    return result;
  }
  function load() {
    if(nativeCatalogReady)return;
    if(!catalogLoadPromise)catalogLoadPromise=loadCatalog().finally(()=>{catalogLoadPromise=null;});
    return catalogLoadPromise;
  }
  async function loadCatalog() {
    $('retry').hidden=true;$('notice').hidden=false;$('notice').textContent='正在载入音乐收藏…';
    if(nativeLibraryError){nativeLibraryError=false;nativeLibraryData=null;notifyNativeLibrary();}
    try {
      const [catalog]=await Promise.all([catalogSync.load(),catalogSync.loadSharePages()]);
      applyCatalog(catalog);
    }
    catch {
      $('notice').textContent='音乐库加载失败，请联网后重试';$('retry').hidden=false;
      nativeLibraryError=true;nativeLibraryData=null;notifyNativeLibrary();return;
    }
    $('notice').hidden=true;$('notice').textContent='';
    const shareParams = new URLSearchParams(location.search);
    const sharedId = shareParams.get('track');
    if(!current && sharedId) {
      const shared = get(sharedId), album = albums.find(a=>a.tracks.some(t=>t.id===sharedId));
      if(shared && album) {
        queue=album.tracks;view='albums';selected=album;setCurrent(shared);
        if(shareParams.get('full')==='1') openFull();
        if(shareParams.get('autoplay')==='1') play(shared,album.tracks);
      }
    }
    if(!current)restorePlaybackSession();
    render();
    navigationReady=true;
    if(!sharedId&&history.state?.[navigationKey]?.pageSchema===2)restoreNavigation(history.state[navigationKey]);
    else {if(!sharedId){view='home';selected=null;activePlaylist=null;artistContext=null;navigationDepth=0;render();}rememberNavigation();}
    if(!sharedId&&launchPage&&view==='home'&&!navigationDepth&&!isFullOpen())restoreMusicPage(launchPage);
    nativeCatalogReady=true;nativeLibraryData=null;notifyNativeLibrary();
    warmAlbumGrid();
    for(const [action,position] of nativePendingCommands.splice(0))nativeCommand(action,position);
    notifyNativeNavigation();notifyNativePlayback(true);
  }
  function applyAppleMusic() {
    favorites.clear();for(const id of appleMusic.favorites){const e=appleMusic.entries[id];favorites.add(e.trackId||'apple:'+id);}
    $('fixed-playlists').innerHTML=appleMusic.playlists.map(p=>`<button type="button" class="music-entry playlist-entry" data-playlist="${esc(p.id)}"><span class="music-entry-icon">${icon(p.id==='deer'?'deer':p.id==='shenzhen'?'city':'list')}</span><span class="music-entry-copy"><strong>${esc(p.name)}</strong></span><span class="music-entry-count">${p.entries.length}首</span><span class="music-entry-arrow">${icon('arrow')}</span></button>`).join('');
    const artists=[...new Set([...tracks.flatMap(t=>[t.albumArtist,...artistNames(t.artist)]).filter(Boolean),...Object.values(appleMusic.entries).flatMap(e=>artistNames(e.artist))])].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    const previous=$('artist').value;$('artist').innerHTML='<option value="">全部歌手</option>'+artists.map(a=>`<option>${esc(a)}</option>`).join('');$('artist').value=previous;
  }
  // Android owns the surrounding navigation, media notification and theme.
  // The audio element, queue, recovery tokens and cache remain the web player's.
  var nativeReady=false,nativeCatalogReady=false,nativePendingCommands=[],nativeLastPlaybackAt=0,nativeLastPlaybackKey='',nativeLastNavigation='',nativeLastSettings='';
  let nativeLibraryEnabled=false,nativeLibraryError=false,nativeLibraryData=null,nativeVisibleAlbums=[];
  let nativeLastLibraryData=null,nativeLastLibraryPlayback='';
  function nativeAlbumPageKey(album){return 'album:'+album.tracks[0].id;}
  function nativeLibraryPageKey() {
    if(!nativeLibraryEnabled)return '';
    if(view==='albums')return selected?nativeAlbumPageKey(selected):artistContext?'artist:'+artistContext:'albums';
    if(view==='songs'||view==='favorites')return view;
    return view==='playlist'&&activePlaylist?'playlist:'+activePlaylist.id:'';
  }
  function enableNativeLibrary() {
    if(typeof window.RoyToolsMusicBridge?.onLibraryState!=='function')return false;
    if(!nativeLibraryEnabled){nativeLibraryEnabled=true;$('albums').replaceChildren();render();}
    return true;
  }
  function makeNativeLibraryData(pageKey) {
    const tracks=$('songs')._songRows||[];
    const collection=view==='favorites'||view==='playlist';
    const entries=collection?(view==='favorites'?appleMusic?.favorites:activePlaylist?.entries):null;
    const filters=Object.entries(musicSelectTitles).map(([id,title])=>{
      const select=$(id);
      return {id,title,selected:select.value,enabled:!select.disabled,options:[...select.options]
        .filter(option=>!option.disabled&&!option.hidden)
        .map(option=>({value:option.value,label:option.textContent}))};
    });
    const occurrences=new Map();
    const rows=tracks.map(track=>{
      const base=track.appleId||track.id;
      const occurrence=occurrences.get(base)||0;
      occurrences.set(base,occurrence+1);
      return {
        key:JSON.stringify([base,occurrence]),id:track.id,title:track.title,artist:track.artist,
        album:track.album,duration:time(track.duration),artwork:track.cover?picture(track):'',
        favorite:isFavorite(track.id),playable:canPlay(track),canOpenAlbum:!!track.albumKey,
        artists:artistNames(track.artist),sourceUrl:track.sourceUrl,sourceStatus:track.sourceStatus
      };
    });
    const error=nativeLibraryError?'音乐库加载失败，请联网后重试':
      collection&&appleError?'Apple Music歌单加载失败，请重试':'';
    const albumInfo=album=>({
      key:album.key,title:album.title,artist:album.artist,meta:albumDetails(album),
      artwork:album.tracks[0]?.cover?picture(album.tracks[0]):'',artists:artistNames(album.artist)
    });
    const albumGrid=view==='albums'&&!selected;
    return {
      pageKey,query:$('search').value,canReset:hasViewFilters(),
      loading:!error&&(!nativeCatalogReady||(collection&&!appleMusic)),
      error,count:albumGrid?nativeVisibleAlbums.length:rows.length,collectionCount:entries?.length??rows.length,
      updatedAt:collection&&appleMusic?.updatedAt?'更新于'+new Date(appleMusic.updatedAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}):'',
      canPlayAll:(collection||!!selected)&&!!$('songs')._tracks?.length,
      canDownloadAll:selected?!!selected.tracks.length:collection&&!!$('download-playlist')&&!$('download-playlist').disabled,
      albums:albumGrid?nativeVisibleAlbums.map(albumInfo):[],
      album:selected?albumInfo(selected):null,
      filters,rows
    };
  }
  function notifyNativeLibrary() {
    const pageKey=nativeLibraryPageKey();
    if(!pageKey){nativeLastLibraryData=null;return;}
    const currentTrackId=current?.id||'';
    const playing=!!current&&!audio.paused&&!audio.ended&&!pendingTrackId&&!playbackBlocked;
    const canClearQueue=nextUp.length>0;
    const playback=JSON.stringify([currentTrackId,playing,canClearQueue]);
    if(!nativeLibraryData)nativeLibraryData=makeNativeLibraryData(pageKey);
    if(nativeLibraryData===nativeLastLibraryData&&playback===nativeLastLibraryPlayback)return;
    if(nativeCall('onLibraryState',JSON.stringify({...nativeLibraryData,currentTrackId,playing,canClearQueue}))){
      nativeLastLibraryData=nativeLibraryData;nativeLastLibraryPlayback=playback;
    }
  }
  function libraryAction(pageKey,action,value) {
    if(!pageKey||pageKey!==nativeLibraryPageKey()||typeof action!=='string'||historyBackPending||isFullOpen()||nativeOverlayOpen())return false;
    if(action.startsWith('filter:'))return nativeChooseOption(action.slice('filter:'.length),value);
    if(action==='search'||action==='reset'){
      clearTimeout(searchTimer);
      $('search').value=action==='search'?value:'';
      if(action==='reset')$('artist').value=artistContext||'';
      render();rememberNavigation();return true;
    }
    if(action==='retry'){
      load();
      return true;
    }
    if(action==='locate'){locateCurrentTrack();return true;}
    if(action==='clearQueue'){clearInsertions();return true;}
    if(view==='albums'){
      if(selected){
        if(action==='playAll'){playAlbum({tracks:$('songs')._tracks});return true;}
        if(action==='downloadAll'){confirmCollectionDownload(selected.tracks,'专辑《'+selected.title+'》');return true;}
        if(action==='artist'&&artistNames(selected.artist).includes(value))return openArtist(value);
      } else if(['open-album','play-album','download-album'].includes(action)){
        const album=nativeVisibleAlbums.find(item=>item.key===value);
        if(!album)return false;
        if(action==='open-album')openAlbum(album);
        else if(action==='play-album')playAlbum(album);
        else confirmCollectionDownload(album.tracks,'专辑《'+album.title+'》');
        return true;
      }
    }
    if(view==='favorites'||view==='playlist'){
      const target={playAll:'play-playlist',shuffleAll:'shuffle-playlist',downloadAll:'download-playlist'}[action];
      if(typeof target==='string'){$(target)?.click();return true;}
    }
    const rows=$('songs')._songRows||[];
    if(action==='artist'){
      return rows.some(track=>canPlay(track)&&artistNames(track.artist).includes(value))&&openArtist(value);
    }
    const track=rows.find(track=>track.id===value);
    if(!track)return false;
    if(action==='source'&&!canPlay(track)&&track.sourceUrl){
      return nativeCall('openExternal',track.sourceUrl);
    }
    if(!canPlay(track))return false;
    switch(action){
      case 'play':play(track,$('songs')._tracks);break;
      case 'next':addNext(get(track.id)||track);break;
      case 'favorite':like();break;
      case 'share':shareTrack(track);break;
      case 'download':downloadAll([track],'歌曲《'+track.title+'》');break;
      case 'album':openAlbum(albums.find(album=>album.key===track.albumKey));break;
      default:return false;
    }
    return true;
  }
  function nativeOverlayOpen() {
    return ['queue-panel','queue-backdrop','full-queue','full-queue-backdrop','track-more-menu','full-more-menu','album-options','download-item-options']
      .some(id=>{const node=$(id);return !!node&&!node.hidden;})||$('sleep-dialog').open||$('audio-info-dialog').open||
      (nativePlayerEnabled&&isFullOpen()&&!$('playback-recovery').hidden);
  }
  function nativeSettingsState() {
    return {
      budget:Number(audioBudget()),preload:preloadAllowed(),saveWhileListening,cacheBytes,
      catalogVersion,catalogStatus,catalogChecking,
      audioStatus:$('audio-cache-status').textContent||'',lyricStatus:$('lyric-cache-status').textContent||'',coverStatus:$('cover-cache-status').textContent||'',
      audioBusy:!!$('clear-audio-cache').disabled,lyricBusy:!!$('clear-lyric-cache').disabled,coverBusy:!!$('clear-cover-cache').disabled,
      allBusy:allCacheBusy,
      downloadBatch:downloadBatchState(),
      available:'caches' in window,hasCurrent:!!current
    };
  }
  function notifyNativeSettings(force=false) {
    const snapshot=nativeSettingsState();
    if(!nativeReady)return snapshot;
    const state=JSON.stringify(snapshot);
    if(force||state!==nativeLastSettings){nativeLastSettings=state;nativeCall('onSettingsState',state);}
    return snapshot;
  }
  function nativeSettings(action='sync',value) {
    switch(action){
      case 'sync':updateCacheStatus().then(()=>notifyNativeSettings(),()=>notifyNativeSettings());break;
      case 'preload':
        if(typeof value==='boolean'){$('preload-next').checked=value;$('preload-next').dispatchEvent(new Event('change',{bubbles:true}));}
        break;
      case 'saveWhileListening':
        if(typeof value==='boolean'){
          saveWhileListening=value;
          try{localStorage.setItem('roylyl-music-save-listening',String(value));}catch{}
          syncCurrentAudioSave();
        }
        break;
      case 'budget': {
        const budget=Number(value);
        if(value!==null&&value!==undefined&&value!==''&&validBudgets.includes(budget)){$('audio-budget').value=String(budget);$('audio-budget').dispatchEvent(new Event('change',{bubbles:true}));}
        break;
      }
      case 'clearAudio':$('clear-audio-cache').click();break;
      case 'clearLyrics':$('clear-lyric-cache').click();break;
      case 'clearCovers':$('clear-cover-cache').click();break;
      case 'checkCatalog':checkCatalogUpdates();break;
      case 'downloadAll':downloadAll(tracks,'全部曲库','mixed');break;
      case 'downloadLyrics':downloadAll(tracks,'所有歌词','lyrics');break;
      case 'downloadCovers':downloadAll(tracks,'所有专辑封面','covers');break;
      case 'cancelDownload':cancelDownloadBatch();break;
      case 'openDownloads':openMusicPage('downloads');break;
      case 'openActiveDownloads':openMusicPage('activeDownloads');break;
      case 'openCacheSettings':openMusicPage('cacheSettings');break;
      case 'clearAll':clearAllDownloadsAndCaches();break;
    }
    return notifyNativeSettings(true);
  }
  let nativePlayerKey='',nativePlayerGroups=null,nativePlayerMetadata=null;
  let nativePlayerProgressAt=0,nativePlayerPosition=-1,nativePlayerLyricIndex=-2;
  function enableNativePlayer() {
    if(typeof window.RoyToolsMusicBridge?.onPlayerState!=='function')return false;
    nativePlayerEnabled=true;
    notifyNativePlayer();
    return true;
  }
  function notifyNativePlayer(forceProgress=false) {
    if(!nativePlayerEnabled)return;
    const visible=isFullOpen()&&!!current;
    document.documentElement.classList.toggle('native-player-underlay',visible);
    if(!visible){
      nativePlayerKey='';nativePlayerGroups=null;nativePlayerMetadata=null;
      return;
    }
    const control=playbackControl(),duration=playbackDuration();
    const position=Math.max(0,Math.min(savedPlaybackPosition(),duration||0));
    const hasLyrics=lyricTrackId===current.id;
    const groups=hasLyrics?lyricGroups:null,metadata=hasLyrics?lyricMetadata:null;
    const activeIndex=hasLyrics?lyricActiveIndex:-1;
    const lyricStatus=hasLyrics&&lyricState!=='idle'?lyricState:'loading';
    const lyricMessage=hasLyrics?nativeLyricMessage:'正在加载歌词…';
    const state={
      trackId:current.id,title:current.title,artist:current.artist,album:current.album,artwork:current.cover?picture(current):'',
      canOpenAlbum:!!current.albumKey,favorite:isFavorite(current.id),playing:control.icon==='pause',playLabel:control.label,
      buffering:!$('full-status').hidden,canPrevious:canSkipPrevious(),canNext:queue.length>0,duration,
      mode:repeat,modeLabel:modeLabels[repeat],tab:full.querySelector('.full-shell').dataset.mobileView,
      canShowDetails:!$('full-audio-details').hidden,canDownload:canPlay(current),artists:artistNames(current.artist),
      canClearQueue:nextUp.length>0,sleepActive:sleepDeadline>0
    };
    const key=JSON.stringify([state,lyricStatus,lyricMessage,hasLyrics&&nativeLyricRetry]);
    const now=performance.now();
    if(key!==nativePlayerKey||groups!==nativePlayerGroups||metadata!==nativePlayerMetadata){
      const lyrics={status:lyricStatus,message:lyricMessage,retry:hasLyrics&&nativeLyricRetry,
        metadata:metadata||[],groups:(groups||[]).map(group=>({lines:group.lines})),activeIndex,
        hasTimeline:!!groups?.some(group=>group.time!==null)};
      if(!nativeCall('onPlayerState',JSON.stringify({...state,position,lyrics})))return;
      nativePlayerKey=key;nativePlayerGroups=groups;nativePlayerMetadata=metadata;
    } else {
      if(activeIndex===nativePlayerLyricIndex&&
         (Math.abs(position-nativePlayerPosition)<0.05||(!forceProgress&&now-nativePlayerProgressAt<950)))return;
      if(!nativeCall('onPlayerProgress',current.id,position,activeIndex))return;
    }
    nativePlayerPosition=position;nativePlayerLyricIndex=activeIndex;nativePlayerProgressAt=now;
  }
  function playerAction(trackId,action,value) {
    if(!nativePlayerEnabled||!isFullOpen()||current?.id!==trackId||nativeOverlayOpen())return false;
    switch(action){
      case 'tab':
        if(!['cover','lyrics'].includes(value))return false;
        setFullView(value);break;
      case 'seek':
        if(value===null||value===''||!Number.isFinite(Number(value)))return false;
        seekPlayback(Number(value));break;
      case 'previous': $('full-prev').click();break;
      case 'toggle': $('full-play').click();break;
      case 'next': $('full-next').click();break;
      case 'repeat': $('full-repeat').click();break;
      case 'queue': toggleFullQueue(true);break;
      case 'album': {
        const album=albums.find(item=>item.key===current.albumKey);
        if(!album)return false;
        navigateFromPlayer(()=>openAlbum(album));
        break;
      }
      case 'artist':
        if(!artistNames(current.artist).includes(value))return false;
        navigateFromPlayer(()=>openArtist(value));break;
      case 'favorite': $('full-like-mobile').click();break;
      case 'lyricsRetry': loadLyrics(current,{force:true});break;
      case 'details': $('full-audio-details').click();break;
      case 'share': $('full-share-action').click();break;
      case 'download': $('full-download-action').click();break;
      case 'sleep': $('open-sleep-timer').click();break;
      case 'clearQueue': clearInsertions();break;
      default:return false;
    }
    notifyNativePlayer(action==='seek');notifyNativeNavigation();
    return true;
  }
  function notifyNativePlayback(force=false) {
    if(!nativeReady)return;
    notifyNativePlayer(force);
    const playing=!!current&&!audio.paused&&!audio.ended&&!playbackBlocked;
    const position=current?Math.max(0,Number(savedPlaybackPosition())||0):0;
    const duration=current?(loadedTrackId===current.id&&Number.isFinite(audio.duration)?audio.duration:Number(current.duration)||0):0;
    const state={playing,paused:!playing,title:current?.title||'',artist:current?.artist||'',album:current?.album||'',artwork:current?.cover?picture(current):'',position,duration:Math.max(0,duration),canPrevious:canSkipPrevious(),canNext:!!current&&queue.length>0};
    const key=JSON.stringify([state.playing,state.title,state.artist,state.album,state.artwork,state.duration,state.canPrevious,state.canNext]);
    const now=Date.now();
    if(!force&&key===nativeLastPlaybackKey&&now-nativeLastPlaybackAt<1000)return;
    nativeLastPlaybackAt=now;nativeLastPlaybackKey=key;
    nativeCall('onPlaybackState',JSON.stringify(state));
    notifyNativeSettings();
  }
  function nativeNavigationState() {
    let title='音乐',pageKey='home',depth=Math.max(0,navigationDepth);
    if(selected){title=selected.title||'专辑';pageKey=nativeAlbumPageKey(selected);}
    else if(artistContext){title=artistContext;pageKey='artist:'+artistContext;}
    else if(view==='playlist'){title=activePlaylist?.name||'歌单';pageKey='playlist:'+(activePlaylist?.id||'');}
    else if(view==='favorites'){title='我喜欢';pageKey='favorites';}
    else if(view==='songs'){title='全部歌曲';pageKey='songs';}
    else if(view==='albums'){title='专辑';pageKey='albums';}
    else if(view==='playlists'){title='歌单';pageKey='playlists';}
    else if(view==='settings'){title='音乐设置';pageKey='settings';}
    else if(view==='cacheSettings'){title='管理缓存';pageKey='cacheSettings';}
    else if(view==='downloads'){title='已下载曲目';pageKey='downloads';}
    else if(view==='activeDownloads'){title='正在下载';pageKey='activeDownloads';}
    // Menus, queues, timers and filters belong to the current page.
    const fullPlayerOpen=isFullOpen();
    if(fullPlayerOpen){title='正在播放';pageKey='player';depth++;}
    const overlayOpen=nativeOverlayOpen();
    const inPlayerFlow=fullPlayerOpen||playerOriginDepth!==null;
    return {secondary:pageKey!=='home',title,depth,pageKey,inPlayerFlow,overlayOpen,hasCurrent:!!current,
      motion:committedMotion?.id||0,motionDirection:committedMotion?.direction||'',
      canLocatePlaylistTrack:browsedPlaylistHasCurrent(),
      miniPlayerVisible:!!current&&!inPlayerFlow&&!overlayOpen};
  }
  function notifyNativeNavigation() {
    if(!nativeReady||applyingMotion||restoringPage)return;
    const snapshot=nativeNavigationState(),state=JSON.stringify(snapshot);
    if(state===nativeLastNavigation)return;
    saveMusicPage();
    nativeLastNavigation=state;nativeCall('onNavigationState',state);
    if(['settings','cacheSettings'].includes(snapshot.pageKey))notifyNativeSettings(true);
  }
  function nativeHandleBack() {
    if(historyBackPending)return true;
    if($('audio-info-dialog').open)$('audio-info-dialog').close();
    else if($('sleep-dialog').open)$('sleep-dialog').close();
    else if(!$('full-more-menu').hidden)closeFullMore();
    else if(!moreMenu.hidden)closeTrackMenu();
    else if(!albumOptions.hidden)closeAlbumOptions(true);
    else if(!downloadOptions.hidden)closeDownloadOptions(true);
    else if(!$('full-queue').hidden)toggleFullQueue(false);
    else if(!$('queue-backdrop').hidden)toggleQueue(false);
    else if(isFullOpen())closeFull();
    else if(navigationDepth>0)runMusicNavigation('pop',()=>popNavigation());
    else if(view!=='home'||selected||artistContext){nativeGoHome();}
    else return false;
    queueMicrotask(notifyNativeNavigation);return true;
  }
  function nativeGoHome() {
    const modal=isFullOpen()||playerOriginDepth!==null;
    const steps=navigationDepth+(modal?1:0);
    const reset=()=>{
      for(const dialog of document.querySelectorAll('dialog[open]'))if(dialog!==full)dialog.close();
      closeTrackMenu();closeFullMore();closeDownloadOptions();toggleFullQueue(false);toggleQueue(false,true);
      if(steps&&navigationReady){popNavigation(steps);return;}
      if(view==='home'&&!selected&&!artistContext){window.scrollTo({top:0,behavior:'instant'});return;}
      clearTimeout(searchTimer);leaveFixedSort();view='home';selected=null;activePlaylist=null;artistContext=null;
      $('search').value='';$('artist').value='';navigationDepth=0;playerOriginDepth=null;hideFull();render();
      window.scrollTo({top:0,behavior:'instant'});rememberNavigation();
    };
    if(steps||view!=='home')runMusicNavigation(modal?'dismiss':'pop',reset);else reset();
  }
  function nativeCommand(action,position) {
    if(!['play','pause','toggle','next','previous','seek','openPlayer','openQueue','sync'].includes(action))return false;
    if(!nativeCatalogReady&&action!=='pause'&&action!=='sync'){
      nativePendingCommands.push([action,position]);
      if(nativePendingCommands.length>16)nativePendingCommands.shift();
      return true;
    }
    if(action==='pause'&&!nativeCatalogReady)nativePendingCommands=nativePendingCommands.filter(([name])=>name==='seek'||name==='openPlayer');
    switch(action){
      case 'play':if(current)resumePlayback();else $('play').click();break;
      case 'pause':pausePlayback('system');break;
      case 'toggle':$('play').click();break;
      case 'next':if(current)advance(1);break;
      case 'previous':if(current)advance(-1);break;
      case 'seek':seekPlayback(Number(position));break;
      case 'openPlayer':openFull();break;
      case 'openQueue':if(current){if(isFullOpen())toggleFullQueue(true);else{closeTrackMenu();closeFullMore();toggleQueue(true);}}break;
      case 'sync':checkSleepTimer();break;
      default:return false;
    }
    notifyNativePlayback(true);notifyNativeNavigation();return true;
  }
  function nativePulse() {
    checkSleepTimer();notifyNativePlayback();notifyNativeNavigation();
  }
  function openMusicPage(page) {
    if(!['songs','albums','playlists','settings','cacheSettings','favorites','downloads','activeDownloads'].includes(page))return;
    if(view===page&&!selected&&!artistContext)return;
    runMusicNavigation('push',()=>{
      beginNavigation();if(page==='favorites'||page==='downloads')enterFixedSort();else leaveFixedSort();
      view=page;selected=null;activePlaylist=null;artistContext=null;$('search').value='';$('artist').value='';
      render();finishNavigation();
      if(page==='downloads')refreshDownloadedTracks(downloadsLoadState!=='ready');
    });
  }
  document.querySelectorAll('[data-music-page]').forEach(button=>button.onclick=()=>openMusicPage(button.dataset.musicPage));
  document.querySelector('.now').addEventListener('click',event=>{if(!event.target.closest('button')&&current){if(event.isTrusted)nativeCall('haptic','click');openFull();}});
  $('queue-backdrop').onclick=()=>toggleQueue(false);$('full-queue-backdrop').onclick=()=>toggleFullQueue(false);
  // Consume outside taps before a song row or playback control can receive them.
  document.addEventListener('click',event=>{
    if(!moreMenu.hidden&&!event.target.closest('#track-more-menu,[data-more],[data-queue-more]')){
      closeTrackMenu(true);event.preventDefault();event.stopImmediatePropagation();return;
    }
    if(!albumOptions.hidden&&!event.target.closest('#album-options')){
      closeAlbumOptions(true);event.preventDefault();event.stopImmediatePropagation();return;
    }
    if(!downloadOptions.hidden&&!event.target.closest('#download-item-options,.download-row-options')){
      closeDownloadOptions(true);event.preventDefault();event.stopImmediatePropagation();return;
    }
    if(!$('full-more-menu').hidden&&!event.target.closest('#full-more-menu,#full-more')){
      closeFullMore(true);event.preventDefault();event.stopImmediatePropagation();
    }
  },true);
  function syncMusicSelects() {
    for(const [id,button] of musicSelectButtons){
      const select=$(id),label=select.selectedOptions[0]?.textContent||musicSelectTitles[id];
      if(button.firstChild.textContent!==label)button.firstChild.textContent=label;
      button.disabled=select.disabled;
      button.setAttribute('aria-label',musicSelectTitles[id]+'：'+label);
    }
  }
  function installMusicSelects() {
    if(typeof window.RoyToolsMusicBridge?.chooseOption!=='function')return;
    for(const id of Object.keys(musicSelectTitles)){
      const select=$(id),button=document.createElement('button');
      button.type='button';button.className='roytools-select-trigger';
      button.setAttribute('aria-haspopup','dialog');
      button.innerHTML='<span></span>'+icon('down');
      button.onclick=()=>{
        if(select.disabled)return;
        const options=[...select.options].filter(option=>!option.disabled&&!option.hidden)
          .map(option=>({value:option.value,label:option.textContent}));
        nativeCall('chooseOption',JSON.stringify({id,options,selected:select.value}));
      };
      select.after(button);select.hidden=true;select.tabIndex=-1;select.setAttribute('aria-hidden','true');
      musicSelectButtons.set(id,button);
    }
    syncMusicSelects();
  }
  function nativeChooseOption(id,value) {
    if(!Object.prototype.hasOwnProperty.call(musicSelectTitles,id))return false;
    if($('library').hidden||document.querySelector('.filters').hidden||isFullOpen())return false;
    const select=$(id);
    if(select.disabled||![...select.options].some(option=>option.value===value&&!option.disabled&&!option.hidden))return false;
    select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));return true;
  }
  installMusicSelects();
  function nativeHeaderAction(action){
    if(action==='player-options'&&isFullOpen())toggleFullMore();
    if(action==='playlist-top'||action==='playlist-current')playlistLocation(action);
  }
  window.RoyToolsMusicApp={handleBack:nativeHandleBack,goHome:nativeGoHome,setTheme:applyTheme,command:nativeCommand,pulse:nativePulse,clearLogs:clearPlaybackLogs,settings:nativeSettings,chooseOption:nativeChooseOption,headerAction:nativeHeaderAction,enableNativeLibrary,libraryAction,enableNativePlayer,playerAction};
  function syncCurrentAudioSave(){
    const source=current?audioSource(current):'';
    sendAudioConfig().then(()=>{
      if(saveWhileListening&&current&&source===audioSource(current)&&!audio.paused&&!audio.ended)cacheAudio(source);
    });
  }
  audio.addEventListener('playing',syncCurrentAudioSave);
  audio.addEventListener('pause',()=>sendAudioConfig());
  for(const name of ['play','pause','playing','ended','seeked','error','loadedmetadata','durationchange'])audio.addEventListener(name,()=>notifyNativePlayback(true));
  audio.addEventListener('timeupdate',()=>notifyNativePlayback());
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)saveMusicPage();
    nativePulse();notifyNativePlayback(true);
  });
  new MutationObserver(()=>notifyNativeNavigation()).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden','class']});
  const settingsObserver=new MutationObserver(()=>notifyNativeSettings());
  for(const id of ['audio-cache-status','lyric-cache-status','cover-cache-status'])settingsObserver.observe($(id),{subtree:true,childList:true,characterData:true});
  for(const id of ['clear-audio-cache','clear-lyric-cache','clear-cover-cache'])settingsObserver.observe($(id),{attributes:true,attributeFilter:['disabled']});
  for(const id of ['queue-panel','queue-backdrop','full-queue','full-queue-backdrop','track-more-menu','sleep-dialog'])settingsObserver.observe($(id),{attributes:true,attributeFilter:['hidden','open','class']});
  for(const id of ['audio-budget','preload-next'])$(id).addEventListener('change',()=>notifyNativeSettings());
  document.addEventListener('click',event=>{
    if(event.isTrusted&&event.target.closest('button:not(:disabled),a,select,input[type="checkbox"]'))nativeCall('haptic','click');
  },true);
  let nativeLastStepAt=0;
  document.addEventListener('input',event=>{
    if(!event.isTrusted||!event.target.matches('input[type="range"]'))return;
    const now=Date.now();if(now-nativeLastStepAt>=100){nativeLastStepAt=now;nativeCall('haptic','step');}
  },true);
  rootNavigationState={...navigationSnapshot(),depth:0,scroll:0};
  navigationReady=true;
  if(!history.state?.[navigationKey])rememberNavigation();
  nativeReady=true;render();notifyNativeNavigation();notifyNativePlayback(true);notifyNativeSettings();
  $('retry').onclick=()=>view==='downloads'?refreshDownloadedTracks(true):load();load();
})();
