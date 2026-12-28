const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const bundled = path.resolve(__dirname, "../../android/app/src/main/assets/music/data");
const root = "https://raw.githubusercontent.com/Roylyl/Music/main/";
const site = "https://roylyl.top/music/";
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

function resourceURL(name, revision) {
  if (typeof name !== "string" || name.length > 2048 || /[\\?#:\x00-\x1f]|%(?:2f|5c|2e|00)/i.test(name)) throw Error("曲库资源路径无效");
  // macOS may export decomposed accents. The Music Git tree uses NFC names.
  // Normalize the path only; catalog IDs and playlist keys are opaque.
  const parts = name.normalize("NFC").split("/");
  if (parts.some(s => !s || s === "." || s === "..")) throw Error("曲库资源路径无效");
  const url = new URL(parts.map(encodeURIComponent).join("/"), root);
  if (revision) url.searchParams.set("v", revision);
  return url.href;
}

async function atomicWrite(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, data);
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

function decode(raw) {
  if (!versionPattern.test(raw.version) || (raw.schemaVersion ?? 1) !== 1 || !Array.isArray(raw.tracks) ||
      !raw.tracks.length || raw.tracks.length > 100000 || !Array.isArray(raw.appleMusic?.playlists)) throw Error("曲库格式无效");
  const albums = new Map();
  const byId = new Map();
  const tracks = raw.tracks.map(t => {
    if (typeof t.id !== "string" || !t.id || byId.has(t.id) || typeof t.title !== "string" || !t.title ||
        typeof t.artist !== "string" || typeof t.album !== "string" || !/\.mp3$/i.test(t.src)) throw Error("曲目格式无效");
    const audioURL = resourceURL(t.src, t.audioRevision);
    const coverURL = resourceURL(t.cover, t.coverRevision);
    const lyricsURL = resourceURL(t.src.replace(/\.mp3$/i, ".lrc"), t.lyricRevision);
    const [category, pathArtist] = t.src.split("/");
    const artist = t.albumArtist || pathArtist || t.artist;
    const key = JSON.stringify([category, artist, t.album, t.albumYear, t.releaseEdition]);
    if (!albums.has(key)) albums.set(key, { title: t.album, artist, year: t.albumYear, albumYear: t.albumYear, cover: coverURL, trackIds: [] });
    albums.get(key).trackIds.push(t.id);
    // The exporter's mtime-size revision refers to the final tagged MP3.
    // Separate audio metadata can still describe its pre-tagging length.
    const bytes = Number(/^\d{16,20}-(\d{1,12})$/.exec(t.audioRevision)?.[1]);
    const properties = raw.audioProperties?.[t.id];
    const track = { id: t.id, title: t.title, artist: t.artist, album: t.album, albumArtist: artist, year: t.albumYear, albumYear: t.albumYear, cover: coverURL,
      number: t.trackNumber ?? 0, disc: t.discNumber ?? 0, duration: Number(t.duration) || 0, properties: bytes > 0 ? {...properties, fileSize: bytes} : properties,
      audioURL, coverURL, lyricsURL, noLyrics: !t.lyricRevision && Boolean(t.audioRevision) };
    byId.set(t.id, track);
    return track;
  });
  for (const album of albums.values()) album.trackIds.sort((a,b) => byId.get(a).disc - byId.get(b).disc || byId.get(a).number - byId.get(b).number);
  const resolve = ids => ids.map(id => raw.appleMusic.entries[id]?.trackId).filter(id => byId.has(id));
  function unavailable(ids) {
    return ids.flatMap(id => {
      const entry = raw.appleMusic.entries[id];
      if (!entry || byId.has(entry.trackId)) return [];
      let sourceUrl = "";
      if (typeof entry.sourceUrl === "string" && /^https:\/\//i.test(entry.sourceUrl)) {
        try {
          const address = new URL(entry.sourceUrl);
          if (address.protocol === "https:" && !address.username && !address.password) sourceUrl = address.href;
        } catch { /* An invalid external link must not hide the rest of the playlist. */ }
      }
      return [{id, title:entry.title, artist:entry.artist, album:entry.album, sourceUrl, sourceStatus:entry.sourceStatus}];
    });
  }
  const playlists = raw.appleMusic.playlists.map(p => ({ id: p.id, title: p.name, trackIds: resolve(p.entries), unavailable: unavailable(p.entries) }));
  return { version: raw.version, tracks, albums: [...albums.values()], playlists, playlistUpdatedAt: raw.appleMusic.updatedAt, favoriteUnavailable: unavailable(raw.appleMusic.favorites), favoriteTrackIds: resolve(raw.appleMusic.favorites) };
}

async function fetchText(fetchImpl, url, limit, signal) {
  const response = await fetchImpl(url, { signal, cache: "no-store" });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("曲库服务器未返回有效数据：" + response.status);
  }
  const parts = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > limit) throw Error("曲库文件超过大小限制");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

function shareSet(data) {
  if (!Array.isArray(data) || !data.every(id => typeof id === "string")) throw Error("分享索引无效");
  return new Set(data);
}

function shareURL(id, shares) {
  // Match the web player's canonical link, including punctuation in older track IDs.
  const encoded = encodeURIComponent(id).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  if (shares.has(id) && id !== "." && id !== "..") return site + "share/" + encoded;
  return site + "?track=" + encoded + "&full=1";
}

function createCatalog(folder, fetchImpl) {
  let catalog, shares, byId, externalSources, loading, refreshing;
  async function readLocal(name, parse) {
    try { return parse(JSON.parse(await fs.readFile(path.join(folder, name), "utf8"))); }
    catch { return parse(JSON.parse(await fs.readFile(path.join(bundled, name), "utf8"))); }
  }
  function install(value) {
    catalog = value;
    byId = new Map(value.tracks.map(t => [t.id, t]));
    const missing = [...value.favoriteUnavailable, ...value.playlists.flatMap(p => p.unavailable)];
    externalSources = new Map(missing.filter(entry => entry.sourceUrl).map(entry => [entry.id,entry.sourceUrl]));
  }
  function load() {
    return loading ??= Promise.all([readLocal("catalog.json", decode), readLocal("share-pages.json", shareSet).catch(() => new Set())])
      .then(([data, ids]) => { install(data); shares = ids; }).catch(error => { loading = null; throw error; });
  }
  async function updateShare(signal) {
    const script = await fetchText(fetchImpl, site + "share-pages.js", 1000000, signal);
    const match = /^window\.RoylylMusicShareIds=new Set\((\[[^\r\n]*\])\);\s*$/m.exec(script);
    if (!match) throw Error("分享索引无效");
    const updated = shareSet(JSON.parse(match[1]));
    await atomicWrite(path.join(folder, "share-pages.json"), match[1]);
    shares = updated;
  }
  async function update(signal) {
    await load();
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
    const shareRefresh = updateShare(requestSignal).then(() => true, () => false);
    let message;
    try {
      const m = JSON.parse(await fetchText(fetchImpl, root + "catalog-version.json", 64000, requestSignal));
      if (m.schemaVersion !== 1 || m.catalog !== "catalog.json" || !versionPattern.test(m.version)) throw Error("曲库清单无效");
      const incoming = m.version.split(".").map(Number);
      const installed = catalog.version.split(".").map(Number);
      const diff = incoming.map((v,i) => v - installed[i]).find(Boolean) ?? 0;
      if (diff > 0) {
        const raw = await fetchText(fetchImpl, resourceURL(m.catalog, m.version), 24000000, requestSignal);
        const updated = decode(JSON.parse(raw));
        if (updated.version !== m.version) throw Error("曲库正在发布，请稍后重试");
        await atomicWrite(path.join(folder, "catalog.json"), raw);
        install(updated);
        message = "曲库已更新至" + updated.version;
      } else message = "目前已是最新曲库" + catalog.version;
    } finally {
      if (!(await shareRefresh) && message) message += "，分享索引沿用本地版本";
    }
    return message;
  }
  return { load, get catalog() { return catalog; }, getTrack(id) { const track = byId?.get(id); if (!track) throw Error("找不到这首曲目"); return track; },
    externalSource(id) { const url = externalSources?.get(id); if (!url) throw Error("这首曲目没有外部收听链接"); return url; },
    refresh(signal) { return refreshing ??= update(signal).finally(() => { refreshing = null; }); },
    share(id) { return shareURL(this.getTrack(id).id, shares); } };
}

module.exports = { createCatalog, atomicWrite };
