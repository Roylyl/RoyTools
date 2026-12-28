"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("WinUI封面解码兜底复用播放器的本地图片解码，保留宽高比且不再发出请求", async () => {
  const ready = Promise.withResolvers(), decoded = Promise.withResolvers();
  const webp = new Uint8Array([1,2,3]);
  const png = new Uint8Array([4,5,6]).buffer;
  let command,closed=false;
  const roytools = {
    onCommand(handler) { command=handler; },
    async music(action,payload) {
      if(action==="catalog")return {tracks:[]};
      assert.equal(action,"coverDecoded");
      decoded.resolve(payload);
    },
    media(){},session(){},ready:ready.resolve,notice:ready.reject
  };
  const context=vm.createContext({
    window:{roytools,addEventListener(){}},addEventListener(){},Blob,
    document:{querySelector:()=>new EventTarget()},
    localStorage:{getItem:()=>null},
    async createImageBitmap(blob) {
      assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),webp);
      return {width:1200,height:800,close(){closed=true;}};
    },
    OffscreenCanvas:class {
      constructor(w,h){assert.deepEqual([w,h],[900,600]);}
      getContext(){return {drawImage(){}};}
      async convertToBlob({type}){assert.equal(type,"image/png");return new Blob([png]);}
    }
  });
  for(const name of ["music-player.js","audio-session.js"]){
    const filename=path.join(__dirname,"../src/ui",name);
    vm.runInContext(fs.readFileSync(filename,"utf8"),context,{filename});
  }
  await ready.promise;
  command({action:"decodeCover",value:{token:"ticket",bytes:webp}});
  const result=await decoded.promise;
  assert.equal(result.token,"ticket");
  assert.deepEqual(result.bytes,png);
  assert.equal(closed,true);
});

test("原生切歌指令使隐藏播放器切到下一首，再返回原曲", async () => {
  // Three tracks distinguish the two directions even with repeat-all enabled.
  const ids = ["前一首", "原曲", "后一首"];
  const played = [];
  const audio = Object.assign(new EventTarget(), {
    paused: true, readyState: 4, currentTime: 0, duration: 120,
    pause() { this.paused = true; },
    async play() { this.paused = false; played.push(this.src); }
  });
  const ready = Promise.withResolvers();
  let command, media, session;
  const roytools = {
    onCommand(handler) { command = handler; },
    async music(action) {
      if (action === "catalog") return { tracks: ids.map(id => ({ id, title: id })) };
      assert.equal(action, "preload");
    },
    media(state) { media = state; },
    session(state) { session = state; },
    ready: ready.resolve,
    notice: ready.reject
  };
  const context = vm.createContext({
    window: { roytools, addEventListener() {} }, addEventListener() {},
    document: { querySelector: selector => selector === "audio" ? audio : null },
    localStorage: { getItem: () => null, setItem() {} }
  });
  for (const name of ["music-player.js", "audio-session.js"]) {
    const filename = path.join(__dirname, "../src/ui", name);
    vm.runInContext(fs.readFileSync(filename, "utf8"), context, { filename });
  }
  await ready.promise;
  for (const [action, index] of [["start", 1], ["next", 2], ["previous", 1]]) {
    command({ action, value: action === "start" ? { ids, target: ids[1], shuffle: false } : null });
    assert.equal(session.index, index);
    assert.equal(media.id, ids[index]);
    assert.equal(media.playing, true);
  }
  assert.deepEqual(played, [1, 2, 1].map(i => "roy-media://audio/" + encodeURIComponent(ids[i])));
});
