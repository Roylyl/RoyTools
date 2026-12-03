const element = id => document.getElementById(id);
const main = document.querySelector("main");
const sections = [...main.querySelectorAll("section")];
const browsers = { songs: "全部歌曲", albums: "专辑", playlists: "歌单" };
let catalog;
let byId;
let catalogError = false;

function addResult(row, title, detail) {
  const label = document.createElement("span");
  label.textContent = title;
  const subtitle = document.createElement("span");
  subtitle.className = "detail";
  subtitle.textContent = detail;
  row.append(label, subtitle);
}

function renderResults(page, group, index) {
  const results = element("results");
  results.replaceChildren();
  if (!catalog) {
    element("result-count").textContent = catalogError ? "无法读取内置曲库。" : "正在读取曲库…";
    return;
  }

  const query = element("query").value.trim().toLocaleLowerCase();
  const items = document.createDocumentFragment();
  let count = 0;
  if (page === "songs" || group) {
    const tracks = group ? group.trackIds.map(id => byId.get(id)) : catalog.tracks;
    for (const track of tracks) {
      if (![track.title, track.artist, track.album].some(value => value.toLocaleLowerCase().includes(query))) continue;
      const row = document.createElement("li");
      row.className = "track";
      addResult(row, track.title, track.artist);
      items.append(row);
      count++;
    }
  } else if (index === undefined) {
    catalog[page].forEach((item, position) => {
      if (![item.title, item.artist ?? ""].some(value => value.toLocaleLowerCase().includes(query))) return;
      const row = document.createElement("li");
      const link = document.createElement("a");
      link.className = "list-link";
      link.href = "#" + page + "/" + position;
      const detail = [item.artist, item.trackIds.length + "首"].filter(Boolean).join(" · ");
      addResult(link, item.title, detail);
      row.append(link);
      items.append(row);
      count++;
    });
  }
  const unit = group || page === "songs" ? "首歌曲" : (page === "albums" ? "张专辑" : "个歌单");
  element("result-count").textContent = count === 0 && query ? "没有匹配结果" : count + unit;
  results.append(items);
}

function render(reset = true) {
  const [page, index] = location.hash.slice(1).split("/");
  const isBrowser = Object.hasOwn(browsers, page);
  const active = isBrowser ? "browser" : (sections.some(item => item.id === page && page !== "browser") ? page : "music");
  for (const section of sections) section.hidden = section.id !== active;
  const navPage = isBrowser || active === "library" ? "music" : active;
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === "#" + navPage) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (reset) {
    main.scrollTop = 0;
    element("query").value = "";
  }
  if (!isBrowser) return;

  const group = index !== undefined && page !== "songs" && /^\d+$/.test(index) ? catalog?.[page][Number(index)] : null;
  if (index !== undefined && catalog && !group) {
    location.replace("#" + page);
    return;
  }
  element("browser-heading").textContent = group?.title || browsers[page];
  element("back").textContent = group ? "返回" + browsers[page] : "返回音乐";
  element("back").href = group ? "#" + page : "#music";
  element("query").placeholder = page === "songs" || group ? "搜索歌曲、歌手或专辑" : "搜索" + browsers[page];
  renderResults(page, group, index);
}

async function init() {
  const theme = element("theme");
  const preference = localStorage.getItem("appearance") ?? "system";
  theme.value = ["system", "light", "dark"].includes(preference) ? preference : "system";
  theme.addEventListener("change", () => {
    localStorage.setItem("appearance", theme.value);
    window.roytools.setTheme(theme.value);
  });
  window.roytools.setTheme(theme.value);
  window.roytools.getVersion().then(version => { element("app-version").textContent = version; });
  element("query").addEventListener("input", () => render(false));
  window.addEventListener("hashchange", () => render());
  render();
  try {
    catalog = await window.roytools.loadCatalog();
    byId = new Map(catalog.tracks.map(track => [track.id, track]));
    element("catalog-version").textContent = catalog.version;
  } catch {
    catalogError = true;
    element("catalog-version").textContent = "无法读取内置曲库";
  }
  render(false);
}

init();
