"use strict";
// Audio and OS transport controls stay alive independently of the native window.
(() => {
  const api=window.roytools;
  const covers=new Map();
  const p=new RoyMusicPlayer(document.querySelector("audio"),api,{
    progress:()=>{},update:publishQueue,notice:message=>api.notice(message)
  });
  const coverURL=id=>"roy-media://cover/"+encodeURIComponent(covers.get(p.tracks.get(id)?.cover)||id);
  p.cover=coverURL;
  function publishQueue() {
    api.session({queue:p.queue,index:p.index,order:p.order,deadline:p.deadline||0,
      pending:p.hasPendingInsertions,undo:!!p.undoQueue,error:p.error});
    systemCover(p.track?.id);
  }
  async function pngImage(blob,maxSide) {
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1,maxSide / Math.max(bitmap.width,bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)));
      canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
      return (await canvas.convertToBlob({type:"image/png"})).arrayBuffer();
    } finally { bitmap.close(); }
  }
  async function decodeCover({token,bytes}) {
    const png = await pngImage(new Blob([bytes]),900).catch(()=>null);
    await api.music("coverDecoded",{token,bytes:png});
  }
  let mediaCoverId, coverGeneration = 0, decodedCover;
  async function systemCover(id) {
    if (id === mediaCoverId || !api.mediaCover) return;
    mediaCoverId = id;
    const generation = ++coverGeneration;
    if (!id) return;
    const source = coverURL(id);
    try {
      if (decodedCover?.source !== source) {
        decodedCover = {source, bytes: (async () => {
          const response = await fetch(source);
          if (!response.ok) throw Error("无法读取当前专辑的封面");
          return pngImage(await response.blob(),300);
        })()};
      }
      const payload = await decodedCover.bytes;
      if (generation===coverGeneration && p.track?.id===id) await api.mediaCover(id,payload);
    } catch(error) {
      if (generation===coverGeneration) {
        decodedCover=null;
        api.log?.("music","系统媒体封面加载失败 "+error.message);
      }
    }
  }
  async function loadCatalog() {
    const catalog=await api.music("catalog");
    covers.clear();
    for(const track of catalog.tracks) if(!covers.has(track.cover)) covers.set(track.cover,track.id);
    p.setTracks(catalog.tracks);
  }
  api.onCommand(cmd=>{
    const action=typeof cmd==="string"?cmd:cmd?.action;
    const value=cmd?.value;
    switch(action) {
      case "start": p.start(value.ids,value.target,value.shuffle); break;
      case "togglePlayback": case "toggle": if(p.track)p.toggle(); break;
      case "play": if(p.track)p.begin(); break;
      case "pause": p.pause(); break;
      case "previous": p.step(-1); break;
      case "next": p.step(1); break;
      case "seek": p.seek(Number(cmd.position??value)); break;
      case "insert": p.insert(value); break;
      case "clearInsertions": p.clearInsertions(); break;
      case "undo": p.undo(); break;
      case "order": p.setOrder(value); break;
      case "sleep": p.sleep(value); publishQueue(); break;
      case "select": case "remove": {
        const i=p.queue.findIndex(item=>item.pos===value);
        if(i>=0) action==="select"?p.select(i,true):p.remove(i);
        break;
      }
      case "preload": p.preload(); break;
      case "decodeCover": decodeCover(value).catch(()=>{}); break;
      case "catalog": loadCatalog().catch(e=>api.notice(e.message)); break;
    }
  });
  addEventListener("online",()=>api.network());
  loadCatalog().catch(e=>api.notice(e.message)).finally(()=>api.ready({
    theme:localStorage.getItem("appearance"),keepAwake:localStorage.getItem("music.keepScreen")!=="false"
  }));
})();
