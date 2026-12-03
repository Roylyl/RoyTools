const { readFile } = require("node:fs/promises");
const path = require("node:path");

const bundledCatalog = path.resolve(__dirname, "../../android/app/src/main/assets/music/data/catalog.json");

async function loadCatalog() {
  const catalog = JSON.parse(await readFile(bundledCatalog, "utf8"));
  const albums = new Map();
  const tracks = catalog.tracks.map(track => {
    const [category, pathArtist] = track.src.split("/");
    const artist = track.albumArtist || pathArtist || track.artist;
    const albumKey = JSON.stringify([category, artist, track.album, track.albumYear, track.releaseEdition]);
    if (!albums.has(albumKey)) {
      albums.set(albumKey, { title: track.album, artist, trackIds: [] });
    }
    albums.get(albumKey).trackIds.push(track.id);
    return { id: track.id, title: track.title, artist: track.artist, album: track.album,
      disc: track.discNumber ?? 0, number: track.trackNumber ?? 0 };
  });

  const byId = new Map(tracks.map(track => [track.id, track]));
  for (const album of albums.values()) {
    album.trackIds.sort((left, right) => {
      const a = byId.get(left);
      const b = byId.get(right);
      return a.disc - b.disc || a.number - b.number;
    });
  }

  const library = catalog.appleMusic;
  const playlists = (library?.playlists ?? []).map(playlist => ({
    title: playlist.name,
    trackIds: playlist.entries.map(id => library.entries?.[id]?.trackId).filter(id => byId.has(id))
  }));
  return { version: catalog.version, tracks, albums: [...albums.values()], playlists };
}

module.exports = { loadCatalog };
