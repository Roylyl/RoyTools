const fs = require("node:fs/promises");
const path = require("node:path");
const { createCatalog, atomicWrite } = require("./catalog.cjs");
const { descriptor, MediaStore } = require("./music-media.cjs");

function createMusic({userData, fetchImpl = fetch, log = () => {}, onChange = () => {}, sendCover}) {
  const folder = path.join(userData, "music");
  const stateFile = path.join(folder, "library-state.json");
  const catalog = createCatalog(folder, fetchImpl);
  const defaults = {concurrency: 3, preload: true, saveWhileListening:true, audioLimit:-1, paused:false};
  const settings = {...defaults};
  const downloads = new Map();
  // Retain older local edits on disk. The catalog owns the displayed Apple Music favorites.
  let legacyFavorites;
  const tasks = [];
  const taskByKey = new Map();
  const running = new Set();
  const lifetime = new AbortController();
  let currentAudioKey, currentTrackId, prefetchKey, preloadGeneration = 0;
  let starting, writing = Promise.resolve(), notifyTimer, saveTimer, clearing = false;

  function usage() {
    const result = {audio:0, lyrics:0, cover:0, downloads:0};
    const saved = new Set(downloads.values());
    for (const [key, entry] of store.entries) {
      if (!entry.temporary) result[saved.has(key) ? "downloads" : key.split("-")[0]] += entry.size + (entry.pngSize || 0);
    }
    return result;
  }
  function state() {
    return {...settings, usage:usage(), downloadedIds:[...downloads.keys()],
      tasks:tasks.map(({id,trackId,kind,title,status,received,total,speed,error}) => ({id,trackId,kind,title,status,received,total,speed,error})) };
  }
  function notify() {
    if (notifyTimer || lifetime.signal.aborted) return;
    notifyTimer = setTimeout(() => { notifyTimer = null; onChange(state()); }, 180);
    notifyTimer.unref();
  }
  function persist() {
    const data = JSON.stringify({settings, favorites:legacyFavorites, downloads:[...downloads],
      tasks:tasks.filter(t => t.status !== "done").map(({trackId,kind,status,error}) => ({trackId,kind,status,error}))});
    writing = writing.catch(() => {}).then(() => atomicWrite(stateFile,data));
    return writing;
  }
  function changed() {
    notify();
    if (saveTimer || lifetime.signal.aborted) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persist().catch(() => log("音乐设置写入失败"));
    }, 250);
    saveTimer.unref();
  }
  const store = new MediaStore(path.join(folder,"media"), fetchImpl, {
    sendCover,
    persistent: (asset,size,t) => (t.played && settings.saveWhileListening) || settings.audioLimit < 0 || (settings.audioLimit > 0 && usage().audio + size <= settings.audioLimit),
    progress: (asset, received,total) => {
      const t = taskByKey.get(asset.key);
      if (t) {
        const now=performance.now(), elapsed=now-t.sampleTime;
        if(elapsed>=300 || received===total){
          t.speed=(received-t.sampleBytes)*1000/Math.max(1,elapsed);t.sampleTime=now;t.sampleBytes=received;
        }
        t.received=received;t.total=total;notify();
      }
    },
    completed: (asset, transfer) => {
      if (asset.kind === "audio" && transfer.played && settings.saveWhileListening && !store.entries.get(asset.key)?.temporary) downloads.set(asset.trackId,asset.key);
      const task = taskByKey.get(asset.key);
      // An interactive request may finish a pending/failed batch item while
      // the queue is paused. Do not leave a stale status or download it twice.
      if (task && (task.status === "queued" || task.status === "failed") && !store.entries.get(asset.key)?.temporary) {
        if (asset.kind === "audio") downloads.set(task.trackId,task.id);
        task.status = "done"; task.received = task.total = transfer.received; task.error = "";
      }
      if (task || asset.kind === "audio") changed();
      else notify();
    }
  });
  async function initialize() {
    await Promise.all([catalog.load(), store.init()]);
    let data;
    try { data = JSON.parse(await fs.readFile(stateFile,"utf8")); }
    catch (e) { if (e.code !== "ENOENT") log("音乐设置无法读取，已使用默认值"); return; }
    configure(data.settings || {});
    settings.paused = data.settings?.paused === true;
    legacyFavorites = data.favorites;
    for (const [id,key] of data.downloads ?? []) if (store.entries.has(key)) downloads.set(id,key);
    let recoveredTasks = 0;
    for (const item of data.tasks ?? []) {
      try {
        const t = addTask(catalog.getTrack(item.trackId),item.kind);
        if (t && item.status === "failed") {
          // Older builds treated Electron's string Content-Encoding header as an array.
          if (item.error === "response.headers.content-encoding?.some is not a function") {
            recoveredTasks++;
          } else {
            t.status = "failed";
            t.error = item.error;
          }
        }
      } catch { /* Removed from the current catalog. */ }
    }
    if (recoveredTasks) {
      log("已恢复因响应头解析失败的下载任务：" + recoveredTasks);
      changed();
    }
    schedule();
  }
  function ready() { return starting ??= initialize(); }
  function configure(opts) {
    if (Number.isInteger(opts.concurrency) && opts.concurrency >= 1 && opts.concurrency <= 5) settings.concurrency = opts.concurrency;
    for (const key of ["saveWhileListening","preload"]) if (typeof opts[key] === "boolean") settings[key] = opts[key];
    if ([-1,0,256000000,512000000,1000000000,2000000000,4000000000,8000000000].includes(opts.audioLimit)) settings.audioLimit = opts.audioLimit;
  }
  function addTask(track,kind) {
    const asset = descriptor(track,kind);
    if (asset.missing || store.missing.has(asset.key)) return;
    const entry = store.entries.get(asset.key);
    if (entry && !entry.temporary) {
      if (kind === "audio") downloads.set(track.id,asset.key);
      return;
    }
    const prev = taskByKey.get(asset.key);
    if (prev && prev.status !== "done") return prev;
    if (prev) tasks.splice(tasks.indexOf(prev),1);
    const task = {id:asset.key,trackId:track.id,kind,title:kind === "cover" ? track.album : track.title,
      status:"queued",received:0,total:null,error:"",asset};
    tasks.push(task); taskByKey.set(asset.key,task);
    return task;
  }
  function removeTask(task) {
    const index = tasks.indexOf(task);
    if (index !== -1) tasks.splice(index,1);
    if (taskByKey.get(task.id) === task) taskByKey.delete(task.id);
  }
  async function work(task) {
    running.add(task);
    task.sampleTime=performance.now();task.sampleBytes=0;task.speed=0;
    task.status = "downloading";
    try {
      const file = await store.get(task.asset, { download:task.kind === "audio", gate:() => !settings.paused && [...running].indexOf(task) < settings.concurrency && tasks.includes(task) });
      if (!tasks.includes(task)) return;
      if (task.kind === "audio" && file) downloads.set(task.trackId,task.id);
      task.status = "done"; task.received = file?.size || 0; task.total = task.received;
    } catch (e) {
      if (!tasks.includes(task) || lifetime.signal.aborted) return;
      task.status = "failed"; task.error = e.name === "TimeoutError" ? "请求超时" : e.message;
      log("音乐下载失败：" + task.title);
    } finally {
      running.delete(task);
      store.touch();
      changed();
      schedule();
    }
  }
  function schedule() {
    if (settings.paused || clearing || lifetime.signal.aborted) return;
    while (running.size < settings.concurrency) {
      const task = tasks.find(item => item.status === "queued");
      if (!task) return;
      void work(task);
    }
  }
  async function clear(kind) {
    if (!["all","audio","lyrics","cover"].includes(kind)) throw Error("无效的清理范围");
    if (clearing) throw Error("正在清理音乐缓存");
    const saved = new Set(downloads.values());
    const matches = key => kind === "all" || (key.startsWith(kind+"-") && (kind !== "audio" || !saved.has(key)));
    if (kind !== "all" && tasks.some(t => t.kind === kind && ["queued","downloading"].includes(t.status))) throw Error("请先移除该类型的下载任务");
    clearing = true;
    try {
      for (const task of [...tasks]) if (matches(task.id)) removeTask(task);
      const keys = new Set([...store.entries.keys(), ...store.active.keys(),...store.missing]);
      for (const key of keys) if (matches(key)) await store.remove(key);
      if (kind === "all") downloads.clear();
    } finally { clearing = false; changed(); schedule(); }
  }
  async function cancelPrefetch(exceptKey) {
    const key = prefetchKey;
    if (!key || key === exceptKey) return;
    prefetchKey = undefined;
    const active = store.active.get(key);
    if (active && !active.played && !active.download) await store.cancel(key,true);
  }
  async function invoke(action,payload = {}) {
    await ready();
    if (lifetime.signal.aborted) throw Error("音乐服务已关闭");
    const p = payload || {};
    switch (action) {
      case "catalog": return catalog.catalog;
      case "refresh": {
        const message = await catalog.refresh(lifetime.signal);
        log(message);
        return {catalog:catalog.catalog,message};
      }
      case "share": return catalog.share(p.id);
      case "externalSource": return catalog.externalSource(p.id);
      case "coverFile": {
        const file=await store.get(descriptor(catalog.getTrack(p.id),"cover"),{interactive:true});
        return file?.file || "";
      }
      case "coverPng": {
        const file=await store.coverPng(descriptor(catalog.getTrack(p.id),"cover"));
        notify();
        return file;
      }
      case "coverDecoded": store.finishCover(p); return;
      case "lyrics": {
        const file = await store.get(descriptor(catalog.getTrack(p.id),"lyrics"),{interactive:true});
        return file ? fs.readFile(file.file,"utf8") : "";
      }
      case "state": return state();
      case "enqueue": {
        if (!Array.isArray(p.ids) || p.ids.length > 100000) throw Error("请选择下载曲目");
        const tracks = p.ids.map(id => catalog.getTrack(id));
        for (const track of tracks) for (const kind of (p.includeAssets ? ["audio","lyrics","cover"] : [p.kind ?? "audio"])) addTask(track,kind);
        schedule(); break;
      }
      case "pause":
        settings.paused = p.paused === true;
        for (const task of running) {task.sampleTime=performance.now();task.sampleBytes=task.received;task.speed=0;}
        store.touch(); schedule(); break;
      case "clearQueue": {
        if (clearing) throw Error("正在清理下载任务");
        clearing=true;
        try {
          const active=[...running];
          tasks.length=0;taskByKey.clear();settings.paused=false;
          await Promise.all(active.map(task=>store.cancel(task.id)));
        } finally {clearing=false;store.touch();schedule();}
        break;
      }
      case "removeTask":
      case "prioritize":
      case "retry": {
        const task = taskByKey.get(p.id);
        if (!task) break;
        if (action === "removeTask") {
          removeTask(task);
          await store.cancel(task.id);
        } else if (action === "retry" && task.status === "failed") {
          task.status = "queued"; task.error = ""; task.received = 0;
        } else if (action === "prioritize" && task.status === "queued") {
          tasks.splice(tasks.indexOf(task),1); tasks.unshift(task);
        }
        schedule(); break;
      }
      case "options":
        configure(p); schedule(); store.touch();
        if (!settings.preload || settings.audioLimit === 0) { ++preloadGeneration; await cancelPrefetch(); }
        if (p.saveWhileListening && currentAudioKey && store.entries.has(currentAudioKey)) {
          const asset = descriptor(catalog.getTrack(currentTrackId),"audio");
          if (asset.key === currentAudioKey) { await store.get(asset,{download:true}); downloads.set(currentTrackId,asset.key); }
        }
        break;
      case "preload": {
        const generation = ++preloadGeneration;
        if (!settings.preload || settings.audioLimit === 0 || !p.currentId || !p.id || p.id === p.currentId) { await cancelPrefetch(); return; }
        const current = descriptor(catalog.getTrack(p.currentId),"audio");
        const next = descriptor(catalog.getTrack(p.id),"audio");
        await cancelPrefetch(next.key);
        await store.get(current,{interactive:true});
        if (generation !== preloadGeneration || !settings.preload || lifetime.signal.aborted) return;
        prefetchKey = next.key;
        try { await store.get(next,{interactive:true}); }
        catch (error) { if (generation === preloadGeneration) throw error; }
        finally { if (generation === preloadGeneration) prefetchKey = undefined; }
        return;
      }
      case "clear": await clear(p.kind); break;
      case "removeDownload": {
        const key = downloads.get(p.id);
        if (key) {
          if (![...downloads].some(([id,k]) => id !== p.id && k === key)) await store.remove(key);
          downloads.delete(p.id);
        }
        break;
      }
      default: throw Error("未知音乐操作");
    }
    changed();
    return state();
  }
  async function handle(request) {
    try {
      await ready();
      const u = new URL(request.url);
      if (u.protocol !== "roy-media:" || !["audio","cover"].includes(u.hostname)) return new Response(null,{status:404});
      const track = catalog.getTrack(decodeURIComponent(u.pathname.slice(1)));
      const asset = descriptor(track,u.hostname);
      if (asset.kind === "audio" && request.method === "GET") {
        if (currentAudioKey !== asset.key) {
          currentAudioKey = asset.key; currentTrackId = track.id;
          for (const [key,entry] of store.entries) if (key !== asset.key && entry.temporary) await store.remove(key);
        }
        const {cached,t} = store.start(asset,{interactive:true});
        if (t) t.played = true;
        if (cached && !cached.temporary && settings.saveWhileListening && downloads.get(track.id) !== asset.key) { downloads.set(track.id,asset.key); changed(); }
      }
      return await store.response(asset,request);
    } catch (e) {
      if (!lifetime.signal.aborted) log("读取音乐媒体失败：" + e.message);
      return new Response(null, {status:502});
    }
  }
  async function close() {
    lifetime.abort();
    if (!starting) return;
    try { await starting; } catch { await store.close(); return; }
    clearTimeout(notifyTimer); clearTimeout(saveTimer);
    await store.close();
    await persist();
  }
  return { invoke, handle, close };
}
module.exports = { createMusic };

