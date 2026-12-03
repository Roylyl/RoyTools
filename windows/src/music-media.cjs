const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { createHash, randomUUID } = require("node:crypto");

const limits = { audio: 128 * 1024 ** 2, lyrics: 512000, cover: 8 * 1024 ** 2 };
const maxChunk = 128 * 1024;
function descriptor(track, kind) {
  if (!Object.hasOwn(limits, kind)) throw Error("未知资源类型");
  const url = track[kind === "audio" ? "audioURL" : kind === "cover" ? "coverURL" : "lyricsURL"];
  const name = createHash("sha256").update(url).digest("hex");
  return { kind, url, key: kind + "-" + name, trackId: track.id, expectedSize: kind === "audio" ? track.properties?.fileSize : null, missing: kind === "lyrics" && track.noLyrics };
}
function rangeFor(raw, length) {
  if (!raw) return { start: 0, end: length === null ? Infinity : length - 1, partial: false };
  const m = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (!m || !length || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, length - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(length - 1, Number(m[2])) : length - 1;
  return Number.isSafeInteger(start) && start >= 0 && end >= start && start < length ? { start,end,partial:true } : null;
}
function mime(asset) {
  if (asset.kind === "audio") return "audio/mpeg";
  const ext = new URL(asset.url).pathname.toLowerCase().split(".").pop();
  return { webp: "image/webp", png: "image/png", gif: "image/gif", avif: "image/avif" }[ext] ?? "image/jpeg";
}

class MediaStore {
  constructor(folder, fetchImpl, { persistent, progress, completed }) {
    this.folder = folder;
    this.fetchImpl = fetchImpl;
    this.persistent = persistent;
    this.progress = progress;
    this.completed = completed;
    this.entries = new Map();
    this.active = new Map();
    this.missing = new Set();
    this.closed = false;
  }
  async init() {
    await fs.mkdir(this.folder, { recursive: true });
    for (const item of await fs.readdir(this.folder)) {
      if (item.endsWith(".part")) { await fs.rm(path.join(this.folder,item), {force:true}); continue; }
      if (!/^(audio|lyrics|cover)-[a-f0-9]{64}$/.test(item)) continue;
      const file = path.join(this.folder,item);
      const stat = await fs.stat(file);
      if (stat.isFile() && stat.size) this.entries.set(item, { file, size: stat.size, temporary:false });
    }
  }
  signal(t) {
    const prev = t.changed;
    t.changed = Promise.withResolvers();
    prev.resolve();
  }
  touch() { for (const t of this.active.values()) this.signal(t); }
  async *read(t, start, end) {
    let position = start;
    let reader;
    try {
      while (position <= end) {
        if (t.error) throw t.error;
        if (position >= t.received) {
          if (t.finished) break;
          await t.changed.promise;
          continue;
        }
        if (!reader) {
          // A transfer may be promoted between stat and open.
          const readPath = t.file;
          try { reader = await fs.open(readPath, "r"); }
          catch (error) {
            if (error.code !== "ENOENT" || readPath === t.finalFile) throw error;
            reader = await fs.open(t.finalFile, "r");
          }
        }
        const chunk = Buffer.allocUnsafe(Math.min(end - position + 1, t.received - position, maxChunk));
        const {bytesRead} = await reader.read(chunk, 0, chunk.length, position);
        if (!bytesRead) throw Error("音乐缓存读取中断");
        position += bytesRead;
        yield chunk.subarray(0, bytesRead);
      }
    } finally { await reader?.close(); }
  }
  start(asset, { interactive = false, download = false, gate } = {}) {
    if (this.closed) throw Error("音乐服务已关闭");
    const cached = this.entries.get(asset.key);
    if (cached) return { cached };
    let t = this.active.get(asset.key);
    if (!t) {
      const finalFile = path.join(this.folder, asset.key);
      const file = finalFile + "." + randomUUID() + ".part";
      t = { asset, file, finalFile, received:0, total:null, interactive, download, gate, changed:Promise.withResolvers(), controller:new AbortController() };
      this.active.set(asset.key, t);
      t.promise = this.transfer(t).catch(error => {
        t.error = error;
        throw error;
      }).finally(() => {
        t.finished = true;
        this.signal(t);
        if (this.active.get(asset.key) === t) this.active.delete(asset.key);
      });
      // A protocol request can disappear before the shared writer completes.
      t.promise.catch(() => {});
    } else {
      t.interactive ||= interactive;
      t.download ||= download;
      if (gate) t.gate = gate;
      this.signal(t);
    }
    return { t };
  }
  async transfer(t) {
    const { asset } = t;
    let writer, timeout;
    const resetTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => t.controller.abort(Error("音乐服务器响应超时")), 30000);
      timeout.unref();
    };
    try {
      resetTimeout();
      const res = await this.fetchImpl(asset.url, { signal: t.controller.signal, cache: "no-store" });
      if (asset.kind === "lyrics" && (res.status === 404 || res.status === 410)) {
        await res.body?.cancel(); this.missing.add(asset.key); return null;
      }
      if (res.status !== 200 || !res.body || /text\/html/i.test(res.headers.get("content-type") || "")) {
        await res.body?.cancel(); throw Error("音乐资源下载失败（" + res.status + "）");
      }
      const headerLength = Number(res.headers.get("content-length"));
      const encoding = res.headers.get("content-encoding");
      if (headerLength > limits[asset.kind]) { await res.body.cancel(); throw Error("音乐资源超出大小限制"); }
      t.total = !encoding || encoding === "identity" ? (headerLength || asset.expectedSize || null) : null;
      this.signal(t);
      writer = await fs.open(t.file, "wx");
      for await (const part of res.body) {
        while (!t.interactive && t.gate && !t.gate() && !t.controller.signal.aborted) {
          clearTimeout(timeout);
          await t.changed.promise;
        }
        t.controller.signal.throwIfAborted();
        resetTimeout();
        if (t.received + part.byteLength > limits[asset.kind]) throw Error("音乐资源超出大小限制");
        await writer.writeFile(part);
        t.received += part.byteLength;
        this.progress(asset, t.received, t.total);
        this.signal(t);
      }
      if (!t.received || (t.total && t.received !== t.total)) throw Error("音乐资源未下载完整");
      await writer.close(); writer = null;
      t.controller.signal.throwIfAborted();
      const keep = asset.kind !== "audio" || t.download || this.persistent(asset,t.received,t);
      const file = keep ? t.finalFile : t.file;
      if (keep) await fs.rename(t.file, file);
      t.file = file;
      t.total = t.received;
      const entry = { file, size:t.received, temporary:!keep };
      this.entries.set(asset.key, entry);
      this.completed(asset, t);
      return entry;
    } catch (error) {
      await writer?.close().catch(() => {});
      await fs.rm(t.file, {force:true}).catch(() => {});
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async get(asset, opts) {
    if (asset.missing || this.missing.has(asset.key)) return null;
    const { cached, t } = this.start(asset, opts);
    if (cached && cached.temporary && opts?.download) {
      const file = path.join(this.folder, asset.key);
      await fs.copyFile(cached.file, file);
      await fs.rm(cached.file, { force:true }).catch(() => {});
      cached.file = file; cached.temporary = false;
    }
    return cached ?? t.promise;
  }
  async response(asset, request) {
    if (!["GET","HEAD"].includes(request.method)) return new Response(null, {status:405});
    const raw = request.headers.get("range");
    const {cached,t} = this.start(asset, {interactive:true});
    if (t) {
      while (!t.finished && (t.received === 0 || (raw && !t.total))) await t.changed.promise;
      if (t.error) throw t.error;
    }
    const size = cached ? cached.size : t.total;
    const range = rangeFor(raw,size);
    if (!range) return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+size}});
    const {start,end,partial} = range;
    const headers = { "Accept-Ranges":"bytes","Content-Type":mime(asset),"Cache-Control":"no-store" };
    if (size !== null) headers["Content-Length"] = String(end - start + 1);
    if (partial) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    const stream = request.method === "HEAD" ? null : cached
      ? Readable.toWeb(createReadStream(cached.file, {start, end}))
      : Readable.toWeb(Readable.from(this.read(t,start,end), {objectMode:false}));
    return new Response(stream,{status:partial ? 206 : 200, headers});
  }
  async cancel(key, evenIfInteractive = false) {
    const t = this.active.get(key);
    if (!t || (t.interactive && !evenIfInteractive)) return;
    t.controller.abort(); this.signal(t); await t.promise.catch(() => {});
  }
  async remove(key) {
    await this.cancel(key, true);
    const entry = this.entries.get(key);
    if (entry) { await fs.rm(entry.file, {force:true}); this.entries.delete(key); }
    this.missing.delete(key);
  }
  async close() {
    this.closed = true;
    await Promise.all([...this.active.keys()].map(key => this.cancel(key,true)));
    for (const [key,entry] of this.entries) if (entry.temporary) await this.remove(key);
  }
}

module.exports = { MediaStore, descriptor };

