const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const fs = require("node:fs/promises");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {createMusic} = require("../src/music.cjs");

test("歌曲分享使用网页正式地址，随包曲库无需联网或手动更新", async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(),"roytools-share-"));
  const requests = [];
  const music = createMusic({userData,fetchImpl:url=>{requests.push(url);throw Error("离线");}});
  t.after(async () => {await music.close();await fs.rm(userData,{recursive:true,force:true});});
  const share = id => music.invoke("share",{id});
  assert.equal(await share("apple-9faa100a15829f95"),"https://roylyl.top/music/share/apple-9faa100a15829f95");
  assert.equal(await share("other-Beyond-1989-真的見証-d01-t01"),
    "https://roylyl.top/music/share/other-Beyond-1989-%E7%9C%9F%E7%9A%84%E8%A6%8B%E8%A8%BC-d01-t01");
  await assert.rejects(share("https://example.org/"),/找不到这首曲目/);
  assert.deepEqual(requests,[]);
});

test("旧分享索引按曲目ID精确匹配，未收录时只分享对应播放页，手动刷新后切换至分享页", async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(),"roytools-share-cache-"));
  const folder = path.join(userData,"music");
  await fs.mkdir(folder);
  const ids = ["歌 !'()*#&","歌 !'()*#&2"];
  const tracks = ids.map((id,i)=>({id,title:"同名",album:"专辑",artist:"歌手",src:i+".mp3",cover:"cover.webp"}));
  await fs.writeFile(path.join(folder,"catalog.json"),JSON.stringify({version:"1.0.0",tracks,appleMusic:{entries:{},favorites:[],playlists:[]}}));
  await fs.writeFile(path.join(folder,"share-pages.json"),JSON.stringify([ids[0]]));
  const requests = [];
  const music = createMusic({userData,fetchImpl:async url=>{
    requests.push(url);
    if (url==="https://roylyl.top/music/share-pages.js") return new Response("window.RoylylMusicShareIds=new Set("+JSON.stringify(ids)+");");
    if (url.endsWith("catalog-version.json")) return Response.json({schemaVersion:1,catalog:"catalog.json",version:"1.0.0"});
    throw Error("未知请求");
  }});
  t.after(async () => {await music.close();await fs.rm(userData,{recursive:true,force:true});});
  const share = id => music.invoke("share",{id});
  const encoded = "%E6%AD%8C%20%21%27%28%29%2A%23%26";
  assert.equal(await share(ids[0]),"https://roylyl.top/music/share/"+encoded);
  assert.equal(await share(ids[1]),"https://roylyl.top/music/?track="+encoded+"2&full=1");
  assert.deepEqual(requests,[]);
  await music.invoke("refresh");
  assert.equal(await share(ids[1]),"https://roylyl.top/music/share/"+encoded+"2");
});

test("手动更新与失败回退、下载队列控制、共享缓存及离线恢复", async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(),"roytools-win-music-"));
  const tracks = Array.from({length:8},(_,i) => ({id:"local"+i,title:"歌曲"+i,artist:"歌手",album:"专辑",src:"artist/"+i+".mp3",
    cover:"artist/cover.webp",audioRevision:"1",lyricRevision:i === 7 ? undefined : "1"}));
  const external = "https://music.apple.com/album/123";
  const raw = {version:"1.0.1",schemaVersion:1,tracks,appleMusic:{entries:{first:{trackId:tracks[0].id},external:{sourceUrl:external},invalid:{sourceUrl:"file:///invalid"}},favorites:["first"],
    playlists:[{id:"p",name:"新增歌单",entries:["first","external","invalid"]}]}};
  let manifestVersion = raw.version, offline = false, active = 0, peak = 0;
  const requests = [];
  const payload = Buffer.alloc(32768,42);
  const server = http.createServer(async (req,res) => {
    const pathname = new URL(req.url,"http://localhost").pathname;
    requests.push(pathname);
    if (pathname.endsWith("catalog-version.json")) return res.end(JSON.stringify({schemaVersion:1,catalog:"catalog.json",version:manifestVersion}));
    if (pathname.endsWith("catalog.json")) return res.end(JSON.stringify(raw));
    if (pathname.endsWith("share-pages.js")) return res.end('window.RoylylMusicShareIds=new Set(["local0"]);');
    if (pathname.endsWith(".lrc")) return res.end("[00:00.00]歌词");
    if (pathname.endsWith(".webp")) return res.end("RIFFxxxxWEBP");
    if (!pathname.endsWith(".mp3")) { res.writeHead(404); return res.end(); }
    res.writeHead(200,{"content-length":payload.length});
    active++; peak = Math.max(peak,active);
    res.once("close",()=>active--);
    for (let i=0;i<payload.length && !res.destroyed;i+=4096) {
      res.write(payload.subarray(i,i+4096));
      if (i + 4096 < payload.length) await delay(12);
    }
    res.end();
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const endpoint = "http://127.0.0.1:"+server.address().port;
  const fetchImpl = (url,options) => {
    if (offline) throw Error("离线");
    return fetch(endpoint+new URL(url).pathname,options);
  };
  const legacyFavorites = [["local0",false],["local1",true]];
  const stateFile = path.join(userData,"music","library-state.json");
  await fs.mkdir(path.dirname(stateFile),{recursive:true});
  await fs.writeFile(stateFile,JSON.stringify({favorites:legacyFavorites}));
  let music = createMusic({userData,fetchImpl});
  t.after(async () => {
    await music.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await fs.rm(userData,{recursive:true,force:true});
  });
  const call = (action,p) => music.invoke(action,p);
  const request = (kind,id,range) => music.handle(new Request("roy-media://"+kind+"/"+id,range?{headers:{range}}:{}));
  const wait = async pred => {
    for(let n=0;n<150;n++) {
      const state = await call("state");
      if (pred(state)) return state;
      await delay(15);
    }
    assert.fail("等待队列状态超时");
  };
  assert.equal((await call("catalog")).version,"1.0.0");
  assert.deepEqual(requests,[]);
  let updated = await call("refresh");
  assert.equal(updated.catalog.version,raw.version);
  assert.equal(updated.catalog.playlists[0].title,"新增歌单");
  assert.equal(await call("share",{id:"local0"}),"https://roylyl.top/music/share/local0");
  assert.equal(await call("share",{id:"local1"}),"https://roylyl.top/music/?track=local1&full=1");
  assert.deepEqual(updated.catalog.favoriteTrackIds,["local0"]);
  assert.equal(await call("externalSource",{id:"external"}),external);
  await assert.rejects(call("externalSource",{id:"invalid"}),/没有外部收听链接/);
  await assert.rejects(call("externalSource",{id:external}),/没有外部收听链接/);
  await assert.rejects(call("favorite",{id:"local0",value:false}),/未知音乐操作/);
  manifestVersion = "1.0.2";
  await assert.rejects(call("refresh"),/正在发布/);
  assert.equal((await call("catalog")).version,raw.version);
  await call("options",{concurrency:2});
  await call("pause",{paused:true});
  let s = await call("enqueue",{ids:tracks.slice(0,6).map(x=>x.id)});
  assert(s.tasks.every(t=>t.status==="queued"));
  await call("prioritize",{id:s.tasks[3].id});
  await call("removeTask",{id:s.tasks[4].id});
  await call("pause",{paused:false});
  s = await wait(s=>s.tasks.some(t=>t.received>0));
  assert.equal(s.tasks[0].trackId,"local3");
  await call("pause",{paused:true});
  await delay(50);
  const frozen = (await call("state")).tasks.map(t=>t.received);
  await delay(60);
  assert.deepEqual((await call("state")).tasks.map(t=>t.received),frozen);
  await call("pause",{paused:false});
  s = await wait(s=>s.downloadedIds.length===5);
  assert(peak<=2 && peak>0,"并发峰值="+peak);
  assert(!requests.some(u=>u.endsWith("4.mp3")));
  await call("enqueue",{ids:["local0","local1","local7"],includeAssets:true});
  await wait(s=>s.tasks.every(t=>t.status==="done"));
  assert.equal(requests.filter(u=>u.endsWith(".webp")).length,1);
  assert(!requests.some(u=>u.endsWith("7.lrc")));
  const before = requests.length;
  assert.match(await call("lyrics",{id:"local0"}),/歌词/);
  assert.equal((await (await request("cover","local1")).arrayBuffer()).byteLength,12);
  assert.equal(requests.length,before);
  await call("options",{saveWhileListening:false});
  const response = await request("audio","local6","bytes=0-1023");
  assert.equal(response.status,206); assert.equal((await response.arrayBuffer()).byteLength,1024);
  await wait(s=>s.usage.audio>0);
  await call("enqueue",{ids:["local6"]});
  assert.equal(requests.filter(u=>u.endsWith("6.mp3")).length,1);
  assert((await call("state")).downloadedIds.includes("local6"));
  await call("options",{preload:true,concurrency:5});
  assert.equal((await call("state")).concurrency,5);
  await call("preload",{currentId:"local6",id:"local4"});
  assert.equal(requests.filter(u=>u.endsWith("4.mp3")).length,1);
  assert(!(await call("state")).downloadedIds.includes("local4"));
  await call("options",{preload:false});
  await call("preload",{currentId:"local4",id:"local6"});
  await call("pause",{paused:true});
  await call("enqueue",{ids:["local4","local7"]});
  const savedBeforeClear=(await call("state")).downloadedIds;
  const cleared=await call("clearQueue");
  assert.deepEqual(cleared.tasks,[]);
  assert.deepEqual(cleared.downloadedIds,savedBeforeClear);
  assert.match(await call("lyrics",{id:"local0"}),/歌词/);
  await music.close();
  offline = true;
  music = createMusic({userData,fetchImpl});
  assert.equal((await call("catalog")).version,raw.version);
  assert.deepEqual((await call("catalog")).favoriteTrackIds,["local0"]);
  assert.deepEqual(JSON.parse(await fs.readFile(stateFile,"utf8")).favorites,legacyFavorites);
  const suffix = await request("audio","local6","bytes=-12");
  assert.equal(suffix.status,206); assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),payload.subarray(-12));
  const bad = await request("audio","local6","bytes=999999-"); assert.equal(bad.status,416);
  await call("clear",{kind:"audio"});
  assert((await call("state")).downloadedIds.includes("local6"));
  await call("removeDownload",{id:"local6"}); assert(!(await call("state")).downloadedIds.includes("local6"));
  await call("clear",{kind:"all"}); assert.deepEqual((await call("state")).usage,{audio:0,cover:0,lyrics:0,downloads:0});
});

test("恢复旧版响应头错误的下载，保留暂停、顺序和其他失败记录", async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(),"roytools-queue-recovery-"));
  const folder = path.join(userData,"music");
  await fs.mkdir(folder);
  const tracks = ["a","b","c"].map(id => ({id,title:id,album:"demo",artist:"demo",src:id+".mp3",cover:"demo.webp",lyricRevision:"1"}));
  await fs.writeFile(path.join(folder,"catalog.json"),JSON.stringify({version:"1.0.0",tracks,appleMusic:{entries:{},favorites:[],playlists:[]}}));
  await fs.writeFile(path.join(folder,"library-state.json"),JSON.stringify({settings:{paused:true,concurrency:1},tasks:[
    {trackId:"a",kind:"lyrics",status:"failed",error:"response.headers.content-encoding?.some is not a function"},
    {trackId:"b",kind:"lyrics",status:"failed",error:"HTTP 403"},
    {trackId:"c",kind:"lyrics",status:"queued"}
  ]}));
  const requested = [];
  const music = createMusic({userData, fetchImpl: async url => {
    requested.push(new URL(url).pathname.split("/").pop());
    return new Response("[00:01]歌词");
  }});
  t.after(async () => {await music.close();await fs.rm(userData,{recursive:true,force:true});});
  const state = await music.invoke("state");
  assert.equal(state.paused,true);
  assert.equal(state.concurrency,1);
  assert.deepEqual(state.tasks.map(t=>[t.trackId,t.status,t.error]),[["a","queued",""],["b","failed","HTTP 403"],["c","queued",""]]);
  assert.deepEqual(requested,[]);
  await music.invoke("pause",{paused:false});
  for (let i=0; i<100 && (await music.invoke("state")).tasks[2].status!=="done"; i++) await delay(10);
  assert.deepEqual((await music.invoke("state")).tasks.map(t=>t.status),["done","failed","done"]);
  assert.deepEqual(requested,["a.lrc","c.lrc"]);
});

