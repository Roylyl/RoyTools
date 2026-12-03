"use strict";
(() => {
  const api = window.roytools;
  const $ = id => document.getElementById(id);
  const main = document.querySelector("main");
  const icons = {
    external:"M13 4h7v7m0-7L10 14M8 6H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3",
    play:"M8 4l12 8-12 8Z",pause:"M8 5v14m8-14v14",previous:"M5 5v14m14-14L7 12l12 7Z",next:"M19 5v14M5 5l12 7-12 7Z",
    queue:"M3 6h2m3 0h13M3 12h2m3 0h13M3 18h2m3 0h13",music:"M9 17V6l11-3v13M9 9l11-3M9 17a3 3 0 1 1-3-3m14 2a3 3 0 1 1-3-3",
    album:"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Zm-7 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
    sliders:"M4 6h5m4 0h7M4 12h9m4 0h3M4 18h2m4 0h10M10 4v4m4 2v4m-6 2v4",
    chevron:"m9 5 7 7-7 7",down:"m5 9 7 7 7-7",close:"m6 6 12 12M18 6 6 18",more:"M4 12h1m6 0h1m6 0h1",
    heart:"M20.5 4.8c-2.4-2-6-1.5-8.5 1.4C9.5 3.3 5.9 2.8 3.5 4.8c-3 2.6-2 6.9.4 9.2l8.1 7 8.1-7c2.4-2.3 3.4-6.6.4-9.2Z",
    repeatAll:"m17 2 4 4-4 4M3 13V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-3v4a3 3 0 0 1-3 3H3",
    repeatOne:"m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-3v4a3 3 0 0 1-3 3H3m8-7 2-1v5",
    shuffle:"M3 6h2c6 0 7 12 13 12h3m-4-4 4 4-4 4M3 18h2c2 0 4-2 5-4m4-5c1-2 3-3 5-3h2m-4-4 4 4-4 4",
    add:"M3 5h14M3 10h12M3 15h7m7-2v8m-4-4h8",download:"M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    share:"M12 14V3m-4 4 4-4 4 4M7 10H4v11h16V10h-3",trash:"M3 6h18M9 6V3h6v3M6 7l1 14h10l1-14",
    top:"M4 3h16m-8 18V7m-6 6 6-6 6 6",locate:"M4 9v6m5-10v14m5-11v8m5-5v2",timer:"M21 13a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v6l3 2M9 1h6",
    person:"M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a8 8 0 1 1 16 0v2",info:"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v6m0-10v.2"
  };
  const icon = name => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("aria-hidden","true");
    const path = document.createElementNS(svg.namespaceURI,"path"); path.setAttribute("d",icons[name] || icons.music);
    svg.append(path); return svg;
  };
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function action(label, fn, symbol, cls) {
    const b = el("button", null, cls); b.type = "button"; b.title = label; b.setAttribute("aria-label",label);
    if (symbol) b.append(icon(symbol));
    if (!cls?.includes("music-row-action")) b.append(document.createTextNode(label));
    b.addEventListener("click", () => run(fn)); return b;
  }
  function iconButton(el, symbol, label) {
    if (el.dataset.symbol === symbol && el.title === label) return;
    el.dataset.symbol = symbol; el.title = label; el.setAttribute("aria-label",label); el.replaceChildren(icon(symbol));
  }
  const time = n => Number.isFinite(n) && n >= 0 ? Math.floor(n/60) + ":" + String(Math.floor(n%60)).padStart(2,"0") : "—";
  const bytes = n => !n ? "0B" : n >= 1e9 ? (n/1e9).toFixed(1)+"GB" : n >= 1e6 ? (n/1e6).toFixed(1)+"MB" : Math.ceil(n/1e3)+"KB";
  const textInfo = (name, detail) => {
    const wrap = el("span",null,"music-text"); wrap.append(el("strong",name),el("small",detail)); return wrap;
  };
  const modeNames = {repeatAll:"列表循环",shuffle:"随机播放",repeatOne:"单曲循环"};
  const route = () => location.hash.slice(1).split("/");
  const trackPages = new Set(["songs","albums","playlists","favorites","downloaded","artist"]);
  const labels = {songs:"全部歌曲",albums:"专辑",playlists:"歌单",favorites:"我喜欢",downloaded:"已下载曲目",artist:"歌手"};
  let catalog = {tracks:[],albums:[],playlists:[],favoriteTrackIds:[]};
  let byId = new Map(), covers = new Map(), favorites = new Set();
  let data = {tasks:[],downloadedIds:[],usage:{},concurrency:1,saveWhileListening:true,preload:true,audioLimit:-1};
  let previousRoute = "", playerParent = "", visibleIds = [], collectionIds = [], displayedRows = [], painted = 0;
  let queueMenuKey = null;
  let queueDialog = false, toastTimer, drag = false, lastLyrics = null, activeLyric = -1, lyricLines = [];
  let followingLyrics = true, followTimer, autoScrollPosition;
  let keepScreen = localStorage.getItem("music.keepScreen") !== "false", wakeLock = null, wakeGeneration = 0;
  let failedCatalog = false;
  const p = new RoyMusicPlayer($("music-audio"), api, {progress,update:playerUpdated,notice});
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
          const bitmap = await createImageBitmap(await response.blob());
          try {
            const scale = Math.min(1,300 / Math.max(bitmap.width,bitmap.height));
            const canvas = new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)));
            canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
            return (await canvas.convertToBlob({type:"image/png"})).arrayBuffer();
          } finally { bitmap.close(); }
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
  function coverURL(id) { return "roy-media://cover/" + encodeURIComponent(covers.get(byId.get(id)?.cover) || id); }
  p.cover = coverURL;
  function setImage(img, id) {
    const src = id ? coverURL(id) : "";
    if (img.dataset.src === src) return;
    img.dataset.src = src; img.hidden = !src;
    if (src) img.src = src; else img.removeAttribute("src");
  }
  function thumb(id, fallback = "album") {
    const box = el("span",null,"music-thumb");
    if (id && byId.get(id)?.cover) {
      const img = el("img"); img.alt=""; img.loading="lazy"; img.decoding="async";
      img.addEventListener("error",()=>box.replaceChildren(icon(fallback)),{once:true});
      setImage(img,id);box.append(img);
    } else box.append(icon(fallback));
    return box;
  }
  function notice(msg, duration = 3200) {
    clearTimeout(toastTimer); $("music-toast").hidden=false; $("music-toast").textContent=msg;
    toastTimer=setTimeout(()=>$("music-toast").hidden=true,duration);
  }
  async function run(fn) { try { return await fn(); } catch (error) { notice(error.message || String(error)); } }
  function dialog(title, nodes, asQueue = false) {
    queueDialog = asQueue; $("music-dialog-title").textContent = title;
    $("music-dialog-content").replaceChildren(...nodes);
    if (!$("music-dialog").open) $("music-dialog").showModal();
  }
  function closeDialog(returnToQueue = true) {
    if(queueMenuKey!==null) {
      const key=queueMenuKey;queueMenuKey=null;
      if(returnToQueue && p.track) {
        openQueue();
        $("music-dialog-content").querySelector("[data-queue-key="+CSS.escape(key)+"]")?.focus();
        return;
      }
    }
    $("music-dialog").close(); queueDialog=false;
  }
  function openChild(hash) {
    if (location.hash===hash) return;
    const oldURL=location.href, parent=location.hash||"#music";
    history.pushState({musicParent:parent},"",hash);
    window.dispatchEvent(new HashChangeEvent("hashchange",{oldURL,newURL:location.href}));
  }
  function backFromPlayer() { if(history.state?.musicParent)history.back();else location.replace("#music"); }
  function choices(title, rows) {
    dialog(title, rows.map(([name, fn, symbol, selected]) => {
      const button=action(name, () => { closeDialog(); return fn(); },symbol);
      if(selected!==undefined) button.setAttribute("aria-pressed",String(selected));
      return button;
    }));
  }
  function option(value,text) { const o = el("option",text); o.value=value; return o; }
  function applyCatalog(next) {
    catalog = next; byId=new Map(next.tracks.map(track=>[track.id,track]));
    covers = new Map();
    for (const track of next.tracks) if (track.cover && !covers.has(track.cover)) covers.set(track.cover,track.id);
    favorites=new Set(next.favoriteTrackIds);
    p.setTracks(next.tracks); $("catalog-version").textContent=next.version || "—";
  }
  function applyState(next) {
    if (!next || !Array.isArray(next.tasks)) return;
    const previousIds = data.downloadedIds;
    data=next; $("download-count").textContent=next.tasks.filter(t=>t.status!=="done").length+"项";
    $("saved-count").textContent=next.downloadedIds.length+"首";
    $("cache-size").textContent=bytes((next.usage.audio||0)+(next.usage.cover||0)+(next.usage.lyrics||0));
    $("preload-next").checked=next.preload; $("save-listening").checked=next.saveWhileListening;
    $("download-limit").value=String(next.concurrency);
    if (route()[0]==="downloads") renderDownloads();
    if (route()[0]==="cache") renderCache();
    if (route()[0]==="downloaded" && previousIds.join("|")!==next.downloadedIds.join("|")) renderBrowser(false);
  }
  async function change(op,payload) { const v = await api.music(op,payload); applyState(v); return v; }
  function showFavoriteNotice() { notice("你不能点击，这个按钮仅限Roylyl操作",2500); }
  function favoriteLabel(id) { return favorites.has(id) ? "Apple Music已喜欢" : "Apple Music未喜欢"; }
  async function download(ids,kind="audio",all=false) {
    if (!ids.length) return;
    if (all && !await window.showRoyDialog("批量下载",[],"将下载"+ids.length+"首曲目的"+({audio:"音频及可用歌词和封面",lyrics:"可用歌词",cover:"可用封面"})[kind]+"。","开始下载")) return;
    await change("enqueue",{ids,kind,includeAssets:kind==="audio"});
    notice("已加入下载队列");
  }
  async function share(id) {
    await api.desktop("shareTrack",id);
  }
  function openAlbum(track) {
    const index=catalog.albums.findIndex(item=>item.trackIds.includes(track.id));
    if(index>=0) openChild("#albums/"+index);
  }
  function trackArtists(track) { return track.artist.split(/\s+(?:&|／|\/)\s+|[、;；]/).map(a=>a.trim()).filter(Boolean); }
  function openArtist(track) {
    const artists=trackArtists(track);
    if(artists.length>1) choices("查看歌手",artists.map(a=>[a,()=>openChild("#artist/"+encodeURIComponent(a)),"person"]));
    else openChild("#artist/"+encodeURIComponent(artists[0]||track.artist));
  }
  function audioInfo(track) {
    const props = track.properties || {};
    const card=el("div",null,"music-card");
    for (const [title,value] of [
      ["编码",props.codec],["采样率",props.sampleRate && (props.sampleRate/1000)+"kHz"],
      ["位深",props.bitDepth && props.bitDepth+"bit"],["声道",props.channels],
      ["比特率",props.bitRate && Math.round(props.bitRate/1000)+"kbps"],["文件大小",props.fileSize && bytes(props.fileSize)],["时长",time(track.duration)]
    ]) if(value) { const row=el("div",title,"music-setting");row.append(el("span",String(value)));card.append(row); }
    dialog("歌曲详情",[card]);
  }
  function more(track) {
    const choicesForTrack = [
      ["下一首播放",()=>{p.insert(track.id);notice("已加入待播");},"add"],
      ["分享歌曲",()=>share(track.id),"share"],["下载",()=>download([track.id]),"download"],
      ["查看专辑",()=>openAlbum(track),"album"],["查看歌手",()=>openArtist(track),"person"],
      ["歌曲详情",()=>audioInfo(track),"info"]
    ];
    if(route()[0]==="now") {
      choicesForTrack.push(["定时关闭",sleepMenu,"timer"]);
      if(p.hasPendingInsertions) choicesForTrack.push(["清空待插队",()=>p.clearInsertions(),"trash"]);
    }
    choices(track.title,choicesForTrack);
  }
  function sleepMenu() {
    const schedule=n=>{p.sleep(Date.now()+n*60000);closeDialog();notice("将在"+n+"分钟后暂停");};
    const rows=[30,60,120,180].map(n=>action(n<60?n+"分钟":n/60+"小时",()=>schedule(n),"timer"));
    if(p.deadline) {
      const until=new Date(p.deadline).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
      rows.unshift(el("p","将在"+until+"暂停"),action("取消定时",()=>{p.sleep();closeDialog();notice("已取消定时关闭");},"close"));
    }
    const label=el("label","自定义分钟数","music-setting"),input=el("input");
    input.type="number";input.min="1";input.max="1440";input.placeholder="1–1440";label.append(input);
    const ok=action("开启定时",()=>{if(input.checkValidity()&&input.value)schedule(Number(input.value));},"timer");
    ok.disabled=true;input.addEventListener("input",()=>{ok.disabled=!input.checkValidity()||!input.value;});
    rows.push(label,ok);dialog("定时关闭",rows);
  }
  function openQueue() {
    if(!p.track) return;
    const panel=$("music-dialog-content"), refreshing=queueDialog && $("music-dialog").open;
    const scrollTop=panel.scrollTop, active=document.activeElement;
    const focusKey=active?.dataset.queueKey;
    const rowIndex=active?.closest("li")?.dataset.queueIndex;
    const list=el("ul",null,"music-results");
    for(const [index,entry] of p.queue.entries()) {
      const track=byId.get(entry.id); if(!track) continue;
      const li=el("li");
      li.dataset.queueIndex=String(index);
      if(index===p.index) li.dataset.current="";
      const play=el("button",null,"music-track");
      play.dataset.queueKey="play-"+entry.pos;
      play.append(thumb(track.id),textInfo(track.title,(entry.inserted?"待插播 · ":"")+track.artist));
      play.addEventListener("click",()=>p.select(index,true));
      const key="more-"+entry.pos;
      const showMenu=()=>{
        const item=(label,fn,symbol)=>action(label,()=>{closeDialog();return fn();},symbol);
        const menu=[item("分享歌曲",()=>share(track.id),"share"),item("下载",()=>download([track.id]),"download")];
        if(p.queue.indexOf(entry)>p.index) menu.push(item(entry.inserted?"取消此次插队":"删除待播",()=>p.remove(p.queue.indexOf(entry)),"trash"));
        queueMenuKey=key;dialog(track.title,menu);menu[0].focus();
      };
      const more=action("更多选项",showMenu,"more","music-row-action");
      more.dataset.queueKey=key;li.append(play,more);
      li.addEventListener("contextmenu",e=>{e.preventDefault();showMenu();});
      list.append(li);
    }
    const actions = el("div",null,"music-actions");
    if(p.hasPendingInsertions) {
      const clear=action("清空待插队",()=>p.clearInsertions(),"trash");clear.dataset.queueKey="clear";actions.append(clear);
    }
    if(p.undoQueue) {
      const undo=action("撤销",()=>p.undo(),"repeatAll");undo.dataset.queueKey="undo";actions.append(undo);
    }
    dialog("播放队列",actions.childElementCount?[actions,list]:[list],true);
    if(refreshing) {
      panel.scrollTop=scrollTop;
      if(focusKey) {
        const adjacent=rowIndex==null ? null : list.children[Math.min(Number(rowIndex),list.children.length-1)];
        const focus=panel.querySelector("[data-queue-key="+CSS.escape(focusKey)+"]")
          || adjacent?.querySelector(".music-row-action") || adjacent?.querySelector("button")
          || actions.querySelector("button") || $("music-dialog-title");
        focus.focus({preventScroll:true});
      }
    } else {
      const current=list.querySelector("[data-current]");current?.scrollIntoView({block:"center"});
    }
  }
  function showTopTiles() {
    for(const [href,name,detail,symbol] of [["songs","全部歌曲","搜索歌曲、歌手和专辑","music"],["albums","专辑","按专辑浏览私人乐库","album"],["playlists","歌单","收藏与云端歌单","queue"],["library","设置","缓存与预加载","sliders"]]) {
      const a=el("a");a.href="#"+href;const glyph=el("span",null,"music-tile-icon");glyph.append(icon(symbol));
      a.append(glyph,textInfo(name,detail),icon("chevron"));$("music-tiles").append(a);
    }
  }
  function resetFilters() {
    $("query").value=""; $("filter-artist").value="";
    const [page,raw]=route();
    $("filter-sort").value=page==="songs" || page==="artist" || page==="downloaded" || page==="albums"&&!raw ? "release" : "original";
    $("filter-secondary").value=""; $("filter-direction").value="asc";
  }
  const libraryCollator=new Intl.Collator("zh-CN",{numeric:true});
  function setupFilters(tracks) {
    const previous=$("filter-artist").value;
    const artists=[...new Set(tracks.flatMap(t=>[...trackArtists(t),t.albumArtist]).filter(Boolean))].sort(libraryCollator.compare);
    $("filter-artist").replaceChildren(option("","全部歌手"),...artists.map(a=>option(a,a)));
    if(artists.includes(previous)) $("filter-artist").value=previous;
  }
  function searchText(parts,query) { return parts.filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase().includes(query); }
  function renderBrowser(reset) {
    const [page,raw]=route();
    if(!trackPages.has(page)) return;
    const group=page==="albums"||page==="playlists" ? catalog[page]?.[Number(raw)] : null;
    const artist=page==="artist" ? (()=>{try{return decodeURIComponent(raw??"");}catch{return "";}})() : "";
    const title=artist||group?.title||labels[page];
    $("browser-heading").textContent=title;
    $("browser-heading").title=title;
    $("music-back").href=page==="downloaded"?"#library":group?"#"+page:page==="favorites"?"#playlists":"#music";
    $("music-back").textContent=page==="downloaded"?"返回音乐设置":group?"返回"+labels[page]:page==="favorites"?"返回歌单":"返回音乐";
    if(history.state?.musicParent) {
      const parent=history.state.musicParent;
      $("music-back").href=parent;
      $("music-back").textContent="返回"+(parent==="#now"?"正在播放":labels[parent.slice(1).split("/")[0]]||"音乐");
    }
    backArrow($("music-back"));
    if(reset) resetFilters();
    let list=group ? group.trackIds.map(id=>byId.get(id)).filter(Boolean) :
      page==="artist" ? catalog.tracks.filter(t=>trackArtists(t).includes(artist)||t.albumArtist===artist) :
      page==="favorites" ? catalog.favoriteTrackIds.map(id=>byId.get(id)).filter(Boolean) :
      page==="downloaded" ? data.downloadedIds.map(id=>byId.get(id)).filter(Boolean) : catalog.tracks;
    const sort=$("filter-sort").value;
    if(sort==="original" || sort===$("filter-secondary").value) $("filter-secondary").value="";
    for(const o of $("filter-secondary").options) o.disabled=o.value===sort;
    const secondary=$("filter-secondary").value;
    $("filter-direction").disabled=sort==="original"; $("filter-secondary").disabled=sort==="original";
    const query=$("query").value.trim().normalize("NFKC").toLocaleLowerCase();
    if(reset) setupFilters(list);
    $("filter-artist").disabled=!!artist;
    if(artist) $("filter-artist").value=artist;
    const chosen=$("filter-artist").value;
    const matches=t=>(!chosen || trackArtists(t).includes(chosen) || t.albumArtist===chosen) && searchText([t.title,t.artist,t.albumArtist,t.album],query);
    const direction=$("filter-direction").value==="desc"?-1:1;
    const compare=(a,b,key)=>{
      if(key==="name") return direction*libraryCollator.compare(a.title,b.title);
      if(key==="artist") return direction*libraryCollator.compare(a.artist||"",b.artist||"");
      if(key!=="release") return 0;
      const first=a.albumYear||0, second=b.albumYear||0;
      if(!first||!second) return Number(!first)-Number(!second);
      return direction*(first-second);
    };
    const sortRows=rows=>sort==="original"?rows:rows.sort((a,b)=>compare(a,b,sort)||compare(a,b,secondary));
    const showAlbums = !group && (page==="albums"||page==="artist");
    const isCollection = showAlbums || (!group && page==="playlists");
    collectionIds=isCollection ? [] : list.map(track=>track.id);
    $("filter-details").hidden=page==="playlists"&&!group || page==="albums"&&!!group;
    $("results").classList.toggle("album-grid",showAlbums);
    $("clear-filters").disabled=(!chosen||!!artist)&&!query;
    visibleIds=[];
    const header=$("collection-header");header.replaceChildren();
    if(isCollection) {
      const candidates=showAlbums ? catalog.albums : [{title:"我喜欢",favorite:true,trackIds:catalog.favoriteTrackIds,unavailable:catalog.favoriteUnavailable},...catalog.playlists];
      displayedRows=candidates.map((item,idx)=>({...item,href:item.favorite?"#favorites":"#"+(showAlbums?"albums":page)+"/"+(idx-(page==="playlists"?1:0)),albumYear:byId.get(item.trackIds[0])?.albumYear}))
        .filter(item=>showAlbums ? item.trackIds.some(id=>{const t=byId.get(id);return t && matches(t);}) : searchText([item.title],query));
      sortRows(displayedRows);
    } else {
      list=sortRows(list.filter(matches)); displayedRows=list; visibleIds=list.map(t=>t.id);
      const external=group?.unavailable || (page==="favorites"?catalog.favoriteUnavailable:null) || [];
      displayedRows=displayedRows.concat(external.filter(t=>(!chosen||t.artist===chosen)&&searchText([t.title,t.artist,t.album],query)).map(t=>({...t,unavailable:true})));
      if(group||page==="favorites"||page==="downloaded"||page==="artist") {
        const actions=el("div",null,"music-actions");
        if(collectionIds.length) {
          const play=action(group&&page==="albums"?"播放专辑":"顺序播放",()=>{p.setOrder("repeatAll");p.start(visibleIds);},"play");
          play.disabled=!list.length;actions.append(play);
          if(page!=="albums") {
            const shuffle=action("随机播放",()=>p.start(visibleIds,null,true),"shuffle");
            shuffle.disabled=!list.length;actions.append(shuffle);
          }
          actions.append(action("下载全部",()=>download(collectionIds,"audio",true),"download"));
        }
        if(group&&page==="albums") {
          const card=el("div",null,"album-header"), details=el("div");
          const name=el("h2",group.title),meta=el("small",[group.albumYear||byId.get(group.trackIds[0])?.albumYear,group.trackIds.length+"首"].filter(Boolean).join(" · "));
          name.title=name.textContent;meta.title=meta.textContent;
          const artistLink=el("button",group.artist,"music-link");artistLink.type="button";artistLink.title=group.artist;
          artistLink.addEventListener("click",()=>openChild("#artist/"+encodeURIComponent(group.artist)));
          details.append(name,artistLink,meta,actions);
          card.append(thumb(group.trackIds[0]),details);header.append(card);
        } else {
          header.append(actions);
          if((page==="playlists"||page==="favorites")&&catalog.playlistUpdatedAt) {
            const date = new Date(catalog.playlistUpdatedAt);
            if(!Number.isNaN(date.getTime()))header.append(el("small","更新于"+date.toLocaleDateString("zh-CN"),"caption"));
          }
        }
      }
    }
    $("result-count").textContent=failedCatalog&&!catalog.tracks.length?"曲库读取失败，可在音乐设置中检查更新。":displayedRows.length+(isCollection?showAlbums?"张专辑":"个歌单":"首歌曲");
    $("results").replaceChildren(); painted=0;
    paintMore(); updateCurrentRows();
  }
  function paintMore(toIndex = painted + 60) {
    const fragment=document.createDocumentFragment();
    const [page]=route();
    for (; painted<Math.min(toIndex,displayedRows.length);painted++) {
      const item=displayedRows[painted],row=el("li");
      if(item.href) {
        const a=el("a",null,"music-item-link");a.href=item.href;a.addEventListener("click",e=>{if(!e.ctrlKey&&!e.shiftKey){e.preventDefault();openChild(item.href);}});
        const album=page==="albums" || page==="artist";
        a.append(thumb(album?item.trackIds[0]:null,item.favorite?"heart":album?"album":"queue"),textInfo(item.title,[item.artist,(item.trackIds.length+(item.unavailable?.length||0))+"首"].filter(Boolean).join(" · ")));
        if(!album) a.append(icon("chevron"));row.append(a);
        if(album)row.append(action("播放专辑"+item.title,()=>{p.setOrder("repeatAll");p.start(item.trackIds);},"play","music-row-action album-play"));
      } else if(item.unavailable) {
        row.append(textInfo(item.title||"未命名歌曲",[item.artist,item.sourceStatus==="purchasable"?"待购入":"待补音源"].filter(Boolean).join(" · ")));
        if(item.sourceUrl) row.append(action(item.sourceStatus==="purchasable"?"待购入":"外部收听",()=>api.desktop("openMusicSource",item.id),"external","music-row-action"));
      } else {
        row.dataset.trackId=item.id;
        if(p.track?.id===item.id) row.dataset.current="";
        const play=el("button",null,"music-track");
        play.append(thumb(item.id),textInfo(item.title,[item.artist,time(item.duration)].join(" · ")));
        play.addEventListener("click",()=>p.start(visibleIds,item.id));
        const insert=action("下一首播放",()=>{p.insert(item.id);notice("已加入待播");},"add","music-row-action");
        const fav=action(favoriteLabel(item.id),showFavoriteNotice,"heart","music-row-action");
        fav.setAttribute("aria-pressed",String(favorites.has(item.id)));
        row.append(play,insert,fav,action("更多选项",()=>more(item),"more","music-row-action"));
        if(page==="downloaded") row.append(action("删除下载",async()=>{if(await window.showRoyDialog("删除已下载曲目？",[],item.title,"删除")) await change("removeDownload",{id:item.id});},"trash","music-row-action"));
      }
      fragment.append(row);
    }
    $("results").append(fragment);
  }
  function updateCurrentRows() {
    $("results").querySelectorAll("[data-current]").forEach(row=>row.removeAttribute("data-current"));
    if(p.track) {
      const row=$("results").querySelector("[data-track-id="+CSS.escape(p.track.id)+"]");if(row) row.dataset.current="";
    }
    const canLocate=!!p.track && collectionIds.includes(p.track.id);
    $("list-jumps").hidden=!trackPages.has(route()[0]) || (!canLocate && visibleIds.length<2);
    $("list-jumps").querySelector("[data-music=locate]").hidden=!canLocate;
  }
  function locate() {
    const id=p.track?.id;
    if(!collectionIds.includes(id)) return;
    if(!visibleIds.includes(id)) {
      $("query").value="";$("filter-artist").value="";renderBrowser(false);
    }
    const at=visibleIds.indexOf(id);if(at<0) return;
    if(at>=painted) paintMore(at+1);
    $("results").querySelector("[data-track-id="+CSS.escape(id)+"]")?.scrollIntoView({block:"center"});
  }
  const downloadRows = new Map();
  function renderDownloads() {
    const tasks=data.tasks.filter(t=>t.status!=="done");
    const kinds={audio:"曲目",lyrics:"歌词",cover:"封面"};
    const results=$("download-results"),stats=new Map();
    for(const t of data.tasks)if(t.status==="done"){
      const counts=stats.get(t.kind)||{completed:0,skipped:0};
      if(t.total===0)counts.skipped++;else counts.completed++;
      stats.set(t.kind,counts);
    }
    results.hidden=!stats.size;
    const summary=results.querySelector(".music-card");
    for(const [kind,title] of Object.entries(kinds)){
      let line=summary.querySelector('[data-kind="'+kind+'"]');
      const count=stats.get(kind);
      if(!count){line?.remove();continue;}
      if(!line){line=el("div",title,"music-setting");line.dataset.kind=kind;line.append(el("span"));summary.append(line);}
      const text="已完成"+count.completed+"项"+(count.skipped?" · 已跳过"+count.skipped+"项":"");
      if(line.lastChild.textContent!==text)line.lastChild.textContent=text;
    }
    $("clear-download-queue").disabled=!data.tasks.length;
    $("pause-downloads").textContent=data.paused?"继续全部":"暂停全部"; $("pause-downloads").disabled=!tasks.some(t=>["queued","downloading","paused"].includes(t.status));
    const list=$("download-tasks");
    const active=document.activeElement;
    const focusKey=active?.closest("#download-tasks button")?.dataset.actionKey;
    const wanted=new Set(tasks.map(t=>t.id));
    for(const [id,entry] of downloadRows) if(!wanted.has(id)){entry.row.remove();downloadRows.delete(id);}
    if(!tasks.length) {
      if(!list.firstElementChild) list.append(el("li","暂无正在下载的项目"));
      return;
    }
    if(!downloadRows.size) list.replaceChildren();
    let cursor=list.firstElementChild;
    for(const t of tasks) {
      let entry=downloadRows.get(t.id);
      if(!entry) {
        const row=el("li"), info=textInfo(t.title,"");
        info.firstElementChild.title=t.title;
        const button=(name,op,symbol)=>{const b=action(name,()=>change(op,{id:t.id}),symbol,"music-row-action");b.dataset.actionKey=t.id+":"+op;return b;};
        const progressBar=el("progress");progressBar.setAttribute("aria-label","下载进度");info.append(progressBar);
        entry={row,info,button,progressBar,caption:info.querySelector("small")};downloadRows.set(t.id,entry);
        row.append(info,button("移除","removeTask","trash"));
      }
      if(entry.row!==cursor) list.insertBefore(entry.row,cursor);
      cursor=entry.row.nextElementSibling;
      const paused=data.paused && (t.status==="queued" || t.status==="downloading");
      if(entry.status===t.status && entry.paused===paused && entry.received===t.received && entry.total===t.total && entry.error===t.error) continue;
      if(entry.status!==t.status) {
        entry.extra?.remove();entry.extra=null;
        if(t.status==="queued") entry.extra=entry.button("移到队首","prioritize","top");
        if(t.status==="failed") entry.extra=entry.button("重试","retry","repeatAll");
        if(entry.extra) entry.info.after(entry.extra);
      }
      const status=paused?"已暂停":({done:"完成",failed:"失败",downloading:"下载中",queued:"排队中",paused:"已暂停"})[t.status]||t.status;
      const size=t.total?bytes(t.received)+"/"+bytes(t.total):t.received?bytes(t.received):null;
      const speed=t.speed>0 && t.status==="downloading" && !paused?bytes(t.speed)+"/s":null;
      const detail=[kinds[t.kind],status,size,speed,t.error].filter(Boolean).join(" · ");
      const {caption,progressBar}=entry;
      progressBar.hidden=t.status==="failed";
      if(t.total>0){progressBar.max=t.total;progressBar.value=t.received;}
      else if(t.status==="downloading"&&!paused)progressBar.removeAttribute("value");
      else {progressBar.max=1;progressBar.value=0;}
      if(caption.textContent!==detail) {caption.textContent=detail;caption.title=detail;}
      Object.assign(entry,{status:t.status,paused,received:t.received,total:t.total,error:t.error});
    }
    if(focusKey && document.activeElement!==active) list.querySelector("[data-action-key="+CSS.escape(focusKey)+"]")?.focus({preventScroll:true});
  }
  function renderCache() {
    const box=$("cache-controls");
    if(box.childElementCount) {
      for(const node of box.querySelectorAll("[data-cache-size]")) {
        const value=bytes(data.usage[node.dataset.cacheSize]);
        if(node.textContent!==value) node.textContent=value;
      }
      const limit=box.querySelector("select"), value=String(data.audioLimit??-1);
      if(limit.value!==value) limit.value=value;
      return;
    }
    for(const [kind,title] of [["audio","音乐缓存"],["lyrics","歌词"],["cover","专辑封面"]]) {
      const card=el("div",null,"music-card"),count=el("div","已缓存","music-setting");
      const size=el("span",bytes(data.usage[kind]));size.dataset.cacheSize=kind;count.append(size);
      if(kind==="audio") {
        const label=el("label","缓存上限","music-setting"), select=el("select");
        for(const n of [-1,0,256e6,512e6,1e9,2e9,4e9,8e9]) select.append(option(n,n<0?"无限":n===0?"关闭":bytes(n)));
        select.value=String(data.audioLimit??-1); select.addEventListener("change",()=>run(()=>change("options",{audioLimit:Number(select.value)})));label.append(select);card.append(label);
      }
      card.append(count);const actions=el("div",null,"music-actions");
      if(kind!=="audio") actions.append(action("下载所有"+(kind==="cover"?"封面":"歌词"),()=>download(catalog.tracks.map(t=>t.id),kind,true),"download"));
      actions.append(action("清理"+title,async()=>{if(await window.showRoyDialog("清理"+title+"？",[],"将移除本机保存的"+title+"。","清理")) return change("clear",{kind});},"trash"));
      card.append(actions);box.append(el("h2",title),card);
    }
    box.append(el("h2","全部数据"),action("删除所有下载与缓存",async()=>{if(await window.showRoyDialog("删除所有下载与缓存？",[],"将删除本机保存的歌曲、歌词和封面，并取消下载任务。","全部删除")) return change("clear",{kind:"all"});},"trash"));
  }
  function renderPage(reset = true) {
    const [page] = route();
    const base=page||"music";
    const id=trackPages.has(base)?"browser":document.getElementById(base)?.tagName==="SECTION"?base:
      ["proxy","settings","about"].find(prefix=>base.startsWith(prefix)) || "music";
    const openingPlayer=id==="now" && previousRoute!=="#now";
    const returningToMini=previousRoute==="#now" && location.hash===playerParent;
    if(openingPlayer) playerParent=history.state?.musicParent || "#music";
    document.querySelector("nav").inert=id==="now";
    for(const section of main.querySelectorAll(":scope > section")) section.hidden=section.id!==id;
    const outside=["proxy","settings","about"].find(prefix=>base.startsWith(prefix));
    for(const link of document.querySelectorAll("nav a")) {
      if(link.hash==="#"+(outside||"music")) link.setAttribute("aria-current","page"); else link.removeAttribute("aria-current");
    }
    if(previousRoute!==location.hash) {
      if($("music-dialog").open) closeDialog(false);
      previousRoute=location.hash;
      main.scrollTop=0;
    }
    if(id==="now" && !p.track && catalog.tracks.length) { location.replace("#music"); return; }
    if(id==="browser") renderBrowser(reset);
    if(id==="downloads") renderDownloads();
    if(id==="cache") renderCache();
    if(id==="library" || id==="downloads" || id==="cache" || page==="downloaded") run(async()=>applyState(await api.music("state")));
    playerUpdated();
    if(openingPlayer) { $("now").focus({preventScroll:true});resumeLyricFollow(); }
    else if(returningToMini && p.track) $("mini-player").querySelector(".mini-track").focus({preventScroll:true});
  }
  function playerUpdated() {
    const t=p.track,full=route()[0]==="now";
    systemCover(t?.id);
    $("mini-player").hidden=!t||full; main.classList.toggle("music-has-track",!!t&&!full);
    if(t) {
      $("mini-title").textContent=t.title; $("mini-detail").textContent=[t.artist,t.album].filter(Boolean).join(" · ");
      setImage($("mini-cover"),t.id);
      if(full) {
        setImage($("playing-cover"),t.id);
        for(const [id,value] of [["playing-title",t.title],["playing-album",t.album],["playing-artist",t.artist]]) {
          const label=$(id);label.textContent=value;label.title=value;
        }
        updateFullFavorite();
        loadLyrics(t.id);
      }
      if(queueDialog && $("music-dialog").open) openQueue();
    }
    updateCurrentRows(); progress(); updateWakeLock();
  }
  function updateFullFavorite() {
    const favorite=favorites.has(p.track?.id);
    const button=$("playing-favorite");
    iconButton(button,"heart",favoriteLabel(p.track?.id));
    button.setAttribute("aria-pressed",String(favorite));
  }
  function parseLyrics(raw) {
    const lines=[],plain=[];
    const offset=Number(/\[offset:([+-]?\d+)\]/i.exec(raw)?.[1]||0)/1000;
    for(const line of raw.split(/\r?\n/)) {
      const stamps=[...line.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d+)?)\]/g)];
      const words=line.replace(/\[[^\]]+\]/g,"").trim();
      if(!words) continue;
      if(!stamps.length) {plain.push({at:null,text:words});continue;}
      for(const stamp of stamps) lines.push({at:Math.max(0,Number(stamp[1])*60+Number(stamp[2].replace(":","."))-offset),text:words});
    }
    return lines.length?lines.sort((a,b)=>a.at-b.at):plain;
  }
  async function loadLyrics(id) {
    if(lastLyrics===id) return;lastLyrics=id;activeLyric=-1;lyricLines=[];
    clearTimeout(followTimer);followingLyrics=true;$("lyrics-follow").hidden=true;
    const box=$("lyrics-scroll");box.tabIndex=0;box.textContent="正在读取歌词…";
    try {
      const raw=await api.music("lyrics",{id});
      if(lastLyrics!==id)return;
      if(p.track?.id!==id){lastLyrics=null;return;}
      lyricLines=parseLyrics(raw||"");
      if(!lyricLines.length) {box.textContent="暂无歌词";return;}
      box.replaceChildren(...lyricLines.map((line,index)=>{
        if(line.at===null) return el("p",line.text);
        const b=el("button",line.text);b.tabIndex=index===0?0:-1;
        b.addEventListener("click",()=>{setLyricTabStop(b);p.seek(line.at);resumeLyricFollow();});return b;
      }));
      if(lyricLines[0].at!==null) box.tabIndex=-1;
      box.scrollTop=0;
      updateLyric();
    } catch {
      if(lastLyrics===id) {box.replaceChildren(action("重新加载歌词",()=>{lastLyrics=null;loadLyrics(id);},"repeatAll","lyrics-retry"));}
    }
  }
  function setLyricTabStop(line) {
    const previous=$("lyrics-scroll").querySelector("button[tabindex='0']");
    if(previous && previous!==line) previous.tabIndex=-1;
    line.tabIndex=0;
  }
  function updateLyric() {
    if(route()[0]!=="now"||!lyricLines.length||lyricLines[0].at===null) return;
    let low=0, high=lyricLines.length;
    while(low<high) { const mid=(low+high)>>>1; if(lyricLines[mid].at<=p.position+.08) low=mid+1; else high=mid; }
    const next=low-1;if(next===activeLyric) return;
    const box=$("lyrics-scroll");box.children[activeLyric]?.removeAttribute("aria-current");
    activeLyric=next;
    const line=box.children[next];
    if(line) {
      line.setAttribute("aria-current","true");
      if(!box.contains(document.activeElement)) setLyricTabStop(line);
    }
    if(followingLyrics) centerActiveLyric();
    else $("lyrics-follow").hidden=!line;
  }
  function centerActiveLyric() {
    const box=$("lyrics-scroll"), line=box.children[activeLyric];
    if(!line || route()[0]!=="now") return;
    box.scrollTop+=line.getBoundingClientRect().top-box.getBoundingClientRect().top-(box.clientHeight-line.clientHeight)/2;
    autoScrollPosition=box.scrollTop;
  }
  function resumeLyricFollow() {
    clearTimeout(followTimer);
    followingLyrics=true; $("lyrics-follow").hidden=true; centerActiveLyric();
  }
  function pauseLyricFollow() {
    if(route()[0]!=="now" || !lyricLines.length || lyricLines[0].at===null) return;
    followingLyrics=false; $("lyrics-follow").hidden=activeLyric<0;
    clearTimeout(followTimer); followTimer=setTimeout(resumeLyricFollow,8000);
  }
  function wireLyricScroll() {
    const box=$("lyrics-scroll");
    box.addEventListener("wheel",event=>{if(event.deltaY&&!event.ctrlKey)pauseLyricFollow();},{passive:true});
    box.addEventListener("keydown",event=>{
      if(!["ArrowUp","ArrowDown","PageUp","PageDown","Home","End"].includes(event.key))return;
      pauseLyricFollow();
      const line=event.target.closest("button[tabindex]");
      if(!line)return;
      const page=Math.max(1,Math.floor(box.clientHeight/line.offsetHeight));
      let target;
      switch(event.key) {
        case "Home":target=box.firstElementChild;break;
        case "End":target=box.lastElementChild;break;
        case "ArrowUp":target=line.previousElementSibling;break;
        case "ArrowDown":target=line.nextElementSibling;break;
        case "PageUp":case "PageDown":{
          const index=Array.prototype.indexOf.call(box.children,line);
          target=box.children[Math.max(0,Math.min(box.children.length-1,index+(event.key==="PageUp"?-page:page)))];break;
        }
      }
      event.preventDefault();
      if(target){setLyricTabStop(target);target.focus({preventScroll:true});target.scrollIntoView({block:"nearest"});}
    });
    box.addEventListener("scroll",()=>{
      if(autoScrollPosition!=null && Math.abs(box.scrollTop-autoScrollPosition)<1) {autoScrollPosition=null;return;}
      if(route()[0]==="now" && !box.hidden && box.scrollHeight>box.clientHeight)pauseLyricFollow();
    },{passive:true});
    $("lyrics-follow").addEventListener("click",resumeLyricFollow);
    new ResizeObserver(()=>{if(followingLyrics)centerActiveLyric();}).observe(box);
  }
  async function updateWakeLock() {
    const keep=keepScreen && route()[0]==="now" && !!p.track && !document.hidden;
    if(keep===!!wakeLock||!navigator.wakeLock) return;
    const gen=++wakeGeneration;
    try {
      if(!keep){const lock=wakeLock;wakeLock=null;await lock?.release();return;}
      const lock=await navigator.wakeLock.request("screen");
      if(gen!==wakeGeneration || route()[0]!=="now" || !keepScreen || document.hidden){await lock.release();return;}
      wakeLock=lock;lock.addEventListener("release",()=>{if(wakeLock===lock)wakeLock=null;});
    } catch { /* OS power policy may deny the wake lock. */ }
  }
  function progress() {
    const pause=p.wantPlay||p.playing, label=p.preparing?"取消准备播放":pause?"暂停":"播放";
    for(const button of document.querySelectorAll("[data-music=toggle]")) iconButton(button,pause?"pause":"play",label);
    const mode=$("now").querySelector("[data-music=mode]");iconButton(mode,p.order,"播放顺序："+modeNames[p.order]);
    if(route()[0]!=="now") return;
    $("now").querySelector("[data-music=previous]").disabled=!p.canPlayPrevious;
    $("now").querySelector("[data-music=next]").disabled=!p.canPlayNext;
    const seek=$("music-seek");seek.disabled=!p.duration;
    if(!drag){seek.max=p.duration||1;seek.value=p.position;}
    $("current-time").textContent=time(drag?Number(seek.value):p.position);$("total-time").textContent=time(p.duration);
    $("playback-status").textContent=p.error || (p.preparing ? "正在准备播放…" : "");
    updateLyric();
  }
  function command(message) {
    const name=typeof message==="string"?message:message?.action;
    switch(name) {
      case "favorites": case "showFavorites": location.hash="#favorites";break;
      case "toggle":case "togglePlayback": if(p.track) p.toggle();else location.hash="#music";break;
      case "play": if(p.track)p.begin();break;
      case "pause":p.pause();break; case "next":p.step(1);break;case "previous":p.step(-1);break;
      case "seek":p.seek(Number(message.position));break;
      case "save":p.save();break;
    }
  }
  function wireMiniSwipe() {
    const surface=$("mini-player");
    const metadata=surface.querySelector(".mini-track");
    let start, consumed=false;
    function skip(direction) {
      if(!p.track) return;
      if(p.queue.length<2) {notice("播放队列中只有一首曲目");return;}
      if(direction<0 && p.index===0 && p.order==="shuffle") {notice("已是随机队列的第一首");return;}
      p.step(direction);
    }
    surface.addEventListener("dragstart",event=>event.preventDefault());
    surface.addEventListener("pointerdown",event=>{
      if(!event.isPrimary||event.button!==0)return;
      start={id:event.pointerId,x:event.clientX,y:event.clientY};consumed=false;
      // Keep a tap targeted at its original button when capturing the drag.
      (event.target.closest("button")||surface).setPointerCapture(event.pointerId);
    });
    surface.addEventListener("pointermove",event=>{
      if(start?.id!==event.pointerId)return;
      const dx=event.clientX-start.x,dy=event.clientY-start.y;
      if(Math.abs(dx)>8 && Math.abs(dx)>Math.abs(dy)*1.3)metadata.style.translate=Math.max(-18,Math.min(18,dx*.22))+"px";
    });
    surface.addEventListener("pointerup",event=>{
      if(start?.id!==event.pointerId)return;
      const dx=event.clientX-start.x,dy=event.clientY-start.y;
      consumed=Math.abs(dx)>=36 && Math.abs(dx)>Math.abs(dy)*1.3;
      start=null;metadata.style.translate="";
      if(consumed) skip(dx<0?1:-1);
    });
    surface.addEventListener("pointercancel",()=>{start=null;consumed=false;metadata.style.translate="";});
    surface.addEventListener("click",event=>{
      if(consumed && event.detail) {event.stopImmediatePropagation();event.preventDefault();}
      consumed=false;
    },true);
    let distance=0, switched=false, lastWheel=0;
    surface.addEventListener("wheel",event=>{
      if(event.ctrlKey) return;
      const scale=event.deltaMode===WheelEvent.DOM_DELTA_LINE ? 16 :
        event.deltaMode===WheelEvent.DOM_DELTA_PAGE ? surface.clientWidth : 1;
      const sideways=event.shiftKey || Math.abs(event.deltaX)>Math.abs(event.deltaY)*1.15;
      if(!sideways) {
        // A fixed overlay is not in the hit-tested page's scroll chain.
        if(event.deltaY && main.scrollHeight>main.clientHeight) {
          event.preventDefault();main.scrollTop+=event.deltaY*scale;
        }
        return;
      }
      const amount=(event.deltaX || (event.shiftKey ? event.deltaY : 0))*scale;
      if(!amount) return;
      event.preventDefault();
      const now=performance.now();
      if(now-lastWheel>200 || distance && Math.sign(amount)!==Math.sign(distance)) {distance=0;switched=false;}
      lastWheel=now;
      distance+=amount;
      if(!switched && Math.abs(distance)>=36) {switched=true;skip(Math.sign(distance));}
    },{passive:false});
  }
  function wire() {
    showTopTiles();
    wireMiniSwipe();
    wireLyricScroll();
    for(const link of document.querySelectorAll(".music-page .back")) backArrow(link);
    for(const [name,symbol] of Object.entries({"close-player":"down","current-menu":"more",previous:"previous",next:"next",queue:"queue","close-dialog":"close",top:"top",locate:"locate"})) {
      document.querySelectorAll("[data-music="+name+"]").forEach(b=>iconButton(b,symbol,b.getAttribute("aria-label")||name));
    }
    const handlers={
      "open-player":()=>openChild("#now"),"close-player":backFromPlayer,
      toggle:()=>p.toggle(),previous:()=>p.step(-1),next:()=>p.step(1),queue:openQueue,"close-dialog":closeDialog,
      "current-menu":()=>{if(p.track)more(p.track);},mode:()=>p.setOrder({repeatAll:"shuffle",shuffle:"repeatOne",repeatOne:"repeatAll"}[p.order]),
      "download-all":()=>download(catalog.tracks.map(t=>t.id),"audio",true),top:()=>main.scrollTo({top:0}),locate
    };
    document.querySelectorAll("[data-music]").forEach(b=>b.addEventListener("click",()=>run(handlers[b.dataset.music])));
    $("music-dialog").addEventListener("close",()=>{if(!$("music-dialog").open)queueDialog=false;});
    $("music-dialog").addEventListener("cancel",e=>{if(queueMenuKey!==null){e.preventDefault();closeDialog();}});
    $("music-back").addEventListener("click",e=>{if(history.state?.musicParent){e.preventDefault();history.back();}});
    $("playing-album").addEventListener("click",()=>p.track&&openAlbum(p.track));$("playing-artist").addEventListener("click",()=>p.track&&openArtist(p.track));
    $("playing-favorite").addEventListener("click",showFavoriteNotice);
    const sorts=[["release","发行时间"],["artist","歌手"],["name","名称"]];
    $("filter-sort").replaceChildren(option("original","默认排序"),...sorts.map(s=>option(...s)));
    $("filter-secondary").replaceChildren(option("","不设置"),...sorts.map(s=>option(...s)));
    for(const id of ["filter-sort","filter-secondary","filter-direction","filter-artist"]) $(id).addEventListener("change",()=>renderBrowser(false));
    $("query").addEventListener("input",()=>renderBrowser(false));$("clear-filters").addEventListener("click",()=>{$("query").value="";$("filter-artist").value="";renderBrowser(false);});
    main.addEventListener("scroll",()=>{ if(trackPages.has(route()[0]) && main.scrollTop+main.clientHeight>=main.scrollHeight-180 && painted<displayedRows.length) paintMore(); },{passive:true});
    $("preload-next").addEventListener("change",()=>run(async()=>{await change("options",{preload:$("preload-next").checked});p.preload();}));
    $("save-listening").addEventListener("change",()=>run(()=>change("options",{saveWhileListening:$("save-listening").checked})));
    $("keep-screen").checked=keepScreen;$("keep-screen").addEventListener("change",()=>{keepScreen=$("keep-screen").checked;localStorage.setItem("music.keepScreen",keepScreen);updateWakeLock();});
    for(let n=1;n<=5;n++) $("download-limit").append(option(n,n+"项"));
    $("download-limit").addEventListener("change",()=>run(()=>change("options",{concurrency:Number($("download-limit").value)})));
    $("pause-downloads").addEventListener("click",()=>run(()=>change("pause",{paused:!data.paused})));
    $("clear-download-queue").addEventListener("click",()=>run(async()=>{
      if(await window.showRoyDialog("清空下载队列？",[],"正在下载和排队的任务将取消，已下载的文件会保留。","清空队列"))await change("clearQueue");
    }));
    $("refresh-music").addEventListener("click",()=>run(async()=>{
      const btn=$("refresh-music"); btn.disabled=true;$("catalog-status").textContent="正在检查…";
      try { const result=await api.music("refresh"); applyCatalog(result.catalog);failedCatalog=false;$("catalog-status").textContent=result.message; }
      catch(error) { $("catalog-status").textContent=error.message; }
      finally {btn.disabled=false;}
    }));
    const seek=$("music-seek");
    seek.addEventListener("pointerdown",()=>drag=true);
    seek.addEventListener("input",()=>{$("current-time").textContent=time(Number(seek.value));});
    seek.addEventListener("change",()=>{const target=Number(seek.value);drag=false;p.seek(target);});
    seek.addEventListener("pointerup",()=>{if(drag)queueMicrotask(()=>{drag=false;});});
    seek.addEventListener("pointercancel",()=>{drag=false;progress();});
    for(const img of [$("mini-cover"),$("playing-cover")]) img.addEventListener("error",()=>{img.hidden=true;});
    document.addEventListener("visibilitychange",updateWakeLock);
    window.addEventListener("hashchange",()=>renderPage());
    window.addEventListener("keydown",e=>{
      if(e.defaultPrevented || route()[0]!=="now" || document.querySelector("dialog[open]"))return;
      if(e.key==="Escape"){backFromPlayer();e.preventDefault();}
      else if(e.code==="Space" && p.track && !e.target.closest("input,select,textarea,button,summary,a")){p.toggle();e.preventDefault();}
    });
    api.onCommand(command);
    api.onMusic(event=>{if(event && Array.isArray(event.tasks)) applyState(event);else run(async()=>applyState(await api.music("state")));});
  }
  function backArrow(link) {
    const arrow=icon("chevron");
    arrow.classList.add("music-back-arrow");link.prepend(arrow);
  }
  async function init() {
    wire();renderPage();
    try { const [result,state]=await Promise.all([api.music("catalog"),api.music("state")]);applyCatalog(result);applyState(state); }
    catch(error) {failedCatalog=true;notice("音乐数据加载失败："+error.message);}
    renderPage();
  }
  init().catch(e=>notice("音乐界面加载失败："+e.message));
})();
