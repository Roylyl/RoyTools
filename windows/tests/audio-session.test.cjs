"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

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
