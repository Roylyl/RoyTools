"use strict";

// One audio element owns the session across navigation, tray and system controls.
class RoyMusicPlayer {
  constructor(audio, api, callbacks) {
    this.audio = audio;
    this.api = api;
    this.callbacks = callbacks;
    this.queue = [];
    this.index = -1;
    this.tracks = new Map();
    this.order = "repeatAll";
    this.generation = 0;
    this.pendingPosition = null;
    this.wantPlay = false;
    this.lastSave = this.lastMediaUpdate = 0;
    this.nextToken = 0;
    this.saved = false;
    this.error = "";
    this.cover = id => "roy-media://cover/" + encodeURIComponent(id);
    this.listen();
  }
  get track() { return this.tracks.get(this.queue[this.index]?.id); }
  get canPlayPrevious() { return !!this.track && (this.order !== "shuffle" || this.index > 0); }
  get canPlayNext() { return !!this.track; }
  get hasPendingInsertions() { return this.queue[this.index + 1]?.inserted === true; }
  get duration() { return Number.isFinite(this.audio.duration) ? this.audio.duration : this.track?.duration || 0; }
  get position() { return this.pendingPosition ?? (Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0); }
  get playing() { return !this.audio.paused && !this.audio.ended; }
  get preparing() { return this.wantPlay && (this.audio.paused || this.audio.readyState < 3); }
  setTracks(tracks) {
    this.tracks = new Map(tracks.map(track => [track.id, track]));
    if (!this.saved) {
      this.saved = true;
      let state = null;
      try { state = JSON.parse(localStorage.getItem("music.playback.v1")); } catch {}
      if (state && Array.isArray(state.queue)) {
        const current = state.queue[state.index];
        this.queue = state.queue.filter(entry => entry && this.tracks.has(entry.id));
        this.index = this.queue.indexOf(current);
        if (["repeatAll","shuffle","repeatOne"].includes(state.order)) this.order = state.order;
        this.nextToken = Math.max(this.queue.length, ...this.queue.map(entry => Number(entry.pos) || 0)) + 1;
        if (this.index >= 0) this.select(this.index, false, state.position);
        if (state.deadline > Date.now()) this.sleep(state.deadline);
      }
    } else {
      const current = this.queue[this.index];
      this.queue = this.queue.filter(entry => this.tracks.has(entry.id));
      this.index = this.queue.indexOf(current);
      if (current && this.index < 0) { this.select(this.queue.length ? 0 : -1, false); return; }
    }
    this.emit();
  }
  createEntry(id, inserted = false) { return {id, pos:this.nextToken++, inserted}; }
  start(ids, target, shuffle = false) {
    this.undoQueue = null;
    this.queue = ids.filter(id => this.tracks.has(id)).map(id => this.createEntry(id));
    if (!this.queue.length) return;
    if (shuffle) this.order = "shuffle";
    if (this.order === "shuffle") this.shuffle(this.queue);
    let at = target ? this.queue.findIndex(entry => entry.id === target) : 0;
    if (this.order === "shuffle" && at > 0) {
      this.queue.unshift(this.queue.splice(at, 1)[0]); at = 0;
    }
    this.select(Math.max(0, at), true);
  }
  shuffle(entries) {
    for (let i = entries.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [entries[i], entries[j]] = [entries[j], entries[i]];
    }
  }
  setOrder(order) {
    this.undoQueue = null;
    const selected = this.queue[this.index];
    if (order === "shuffle" && this.order !== order && selected) {
      const pending = this.queue.slice(this.index + 1).filter(entry => entry.inserted);
      const ordinary = this.queue.filter(entry => entry !== selected && !entry.playedInsertion && !entry.inserted);
      this.shuffle(ordinary);
      this.queue = [selected, ...pending, ...ordinary];
      this.index = 0;
    } else if (this.order === "shuffle" && order !== "shuffle" && selected) {
      const pending = this.queue.slice(this.index + 1).filter(entry => entry.inserted);
      this.queue = this.queue.filter(entry => !entry.inserted && !entry.playedInsertion).sort((a,b) => a.pos - b.pos);
      this.index = this.queue.indexOf(selected);
      if (this.index < 0) { this.queue.unshift(selected); this.index = 0; }
      this.queue.splice(this.index + 1, 0, ...pending);
    }
    this.order = order;
    this.save(); this.emit(); this.preload();
  }
  insert(id) {
    if (!this.tracks.has(id)) return;
    if (!this.track) { this.queue=[this.createEntry(id)]; this.select(0,false); return; }
    this.undoQueue = this.queue.slice();
    let at = this.index + 1;
    while (this.queue[at]?.inserted) at++;
    this.queue.splice(at, 0, this.createEntry(id, true));
    this.save(); this.emit(); this.preload();
  }
  remove(index) {
    if (index <= this.index || index >= this.queue.length) return;
    this.undoQueue = this.queue.slice();
    this.queue.splice(index, 1);
    this.save(); this.emit(); this.preload();
  }
  clearInsertions() {
    this.undoQueue = this.queue.slice();
    this.queue = this.queue.filter(entry => !entry.inserted);
    this.save(); this.emit(); this.preload();
  }
  undo() {
    if (!this.undoQueue) return;
    this.queue = this.undoQueue; this.undoQueue = null;
    this.save(); this.emit(); this.preload();
  }
  select(index, play, position = 0) {
    const run = ++this.generation;
    this.wantPlay = play;
    this.undoQueue = null;
    const selected = this.queue[index];
    if (selected?.inserted) { selected.inserted = false; selected.playedInsertion = true; }
    const pending = this.queue.filter(entry => entry.inserted);
    if (selected && pending.length) {
      this.queue = this.queue.filter(entry => !entry.inserted);
      index = this.queue.indexOf(selected);
      this.queue.splice(index + 1, 0, ...pending);
    }
    this.index = index;
    this.error = "";
    this.audio.pause();
    this.pendingPosition = Math.max(0, Number(position) || 0);
    const track = this.track;
    if (!track) {
      this.audio.removeAttribute("src"); this.audio.load(); this.pendingPosition = null;
    } else {
      this.audio.preload = play ? "auto" : "none";
      this.audio.src = "roy-media://audio/" + encodeURIComponent(track.id);
      if (play) this.begin(run);
    }
    this.emit(); this.save();
    if (play && track) this.api.log?.("music","开始播放 " + track.title);
  }
  async begin(run = this.generation) {
    if (!this.track) return;
    this.wantPlay = true;
    if (this.audio.error) { this.select(this.index, true, this.position); return; }
    if (this.audio.ended) this.seek(0);
    try { await this.audio.play(); if (run === this.generation) this.preload(); }
    catch (err) {
      if (run !== this.generation) return;
      if (err.name === "AbortError") {
        if (this.audio.paused) { this.wantPlay = false; this.emit(); }
        return;
      }
      if (!this.error) this.failed("无法播放当前曲目，请检查网络或离线文件。");
    }
  }
  pause() { this.wantPlay = false; this.audio.pause(); this.save(); this.emit(); }
  toggle() { if (this.playing || this.wantPlay) this.pause(); else this.begin(); }
  seek(seconds) {
    if (!this.track || !Number.isFinite(seconds)) return;
    const value = Math.max(0, Math.min(seconds, this.duration || seconds));
    if (this.audio.readyState >= 1) { this.audio.currentTime = value; this.pendingPosition = null; }
    else this.pendingPosition = value;
    this.save(); this.callbacks.progress(); this.publish();
  }
  step(delta, natural = false) {
    if (!this.queue.length) return;
    if (natural && this.order === "repeatOne" && !this.hasPendingInsertions && !this.queue[this.index].playedInsertion) {
      this.select(this.index,true); return;
    }
    const next = this.index + delta;
    if (next >= 0 && next < this.queue.length) { this.select(next,true); return; }
    if (delta < 0 && this.order === "shuffle") return;
    const previous = this.queue[this.index];
    this.queue = this.queue.filter(entry => !entry.playedInsertion);
    if (this.order === "shuffle") {
      this.queue = this.queue.filter(entry => entry !== previous);
      this.shuffle(this.queue);
      if (!previous.playedInsertion) this.queue.push(previous);
    }
    this.select(this.queue.length ? (delta < 0 ? this.queue.length - 1 : 0) : -1, true);
  }
  preload() {
    if (!this.track || !this.wantPlay) return;
    let next = this.queue[this.index + 1];
    if (!next && this.order === "repeatAll" && this.queue.length > 1) next = this.queue[0];
    const repeatsCurrent = this.order === "repeatOne" && !next?.inserted && !this.queue[this.index].playedInsertion;
    const id = next && !repeatsCurrent && next.id !== this.track.id ? next.id : null;
    // A change to repeat-one or the end of a shuffled queue also cancels a previous prefetch.
    this.api.music("preload",{id,currentId:this.track.id}).catch(() => {});
  }
  sleep(deadline = 0) {
    clearTimeout(this.timer);
    this.deadline = deadline;
    if (deadline) this.timer = setTimeout(() => {
      this.deadline = 0; this.pause(); this.callbacks.notice("定时播放已结束");
    }, Math.max(0, deadline - Date.now()));
    this.save();
  }
  listen() {
    this.audio.addEventListener("loadedmetadata", () => {
      if (this.pendingPosition != null) this.seek(this.pendingPosition);
      this.callbacks.progress(); this.publish();
    });
    for (const event of ["play","pause","waiting","playing","durationchange","seeked"]) {
      this.audio.addEventListener(event, () => {
        if (event === "playing") this.error = "";
        if (event === "pause" && !this.wantPlay) this.save();
        this.callbacks.progress(); this.publish();
      });
    }
    this.audio.addEventListener("timeupdate", () => {
      this.callbacks.progress();
      if (Date.now() - this.lastSave > 5000) this.save();
      if (Date.now() - this.lastMediaUpdate > 1000) this.publish();
    });
    this.audio.addEventListener("ended", () => this.step(1, true));
    this.audio.addEventListener("error", () => {
      if (this.track && this.audio.error) this.failed("音频加载失败，点击播放可以重试。");
    });
    window.addEventListener("pagehide", () => this.save());
  }
  failed(message) {
    this.wantPlay = false; this.error = message;
    this.api.log?.("music",message); this.callbacks.notice(message); this.emit();
  }
  emit() { this.callbacks.update(); this.publish(); }
  publish() {
    this.lastMediaUpdate = Date.now();
    const track = this.track;
    this.api.media(track ? {id:track.id, title:track.title, artist:track.artist, album:track.album,
      duration:this.duration, position:this.position, playing:this.playing && !this.preparing, preparing:this.preparing,
      canPlayPrevious:this.canPlayPrevious, canPlayNext:this.canPlayNext, artwork:this.cover(track.id)} : null);
  }
  save() {
    this.lastSave = Date.now();
    try {
      localStorage.setItem("music.playback.v1",JSON.stringify({queue:this.queue,index:this.index,position:this.position,
        order:this.order,deadline:this.deadline || 0}));
    } catch { /* Playback remains available if the user profile is read-only. */ }
  }
}
