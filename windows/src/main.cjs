const path = require("node:path");
const { app, BrowserWindow, ipcMain, Menu, nativeTheme } = require("electron");
const { loadCatalog } = require("./catalog.cjs");

function titleBarColors() {
  return nativeTheme.shouldUseDarkColors
    ? { color: "#1d212b", symbolColor: "#eceef3" }
    : { color: "#f5f6f8", symbolColor: "#25272c" };
}

app.whenReady().then(() => {
  if (process.platform === "win32") app.setAppUserModelId("io.github.roylyl.roytools");
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 680,
    minHeight: 460,
    title: "RoyTools",
    icon: path.resolve(__dirname, "../../RoyTools-icon.png"),
    backgroundColor: titleBarColors().color,
    ...(process.platform === "win32" && {
      titleBarStyle: "hidden",
      titleBarOverlay: { ...titleBarColors(), height: 40 }
    }),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  ipcMain.handle("roytools:catalog", () => loadCatalog());
  ipcMain.handle("roytools:version", () => app.getVersion());
  ipcMain.handle("roytools:theme", (_event, theme) => {
    if (["system", "light", "dark"].includes(theme)) nativeTheme.themeSource = theme;
  });
  nativeTheme.on("updated", () => {
    if (!win.isDestroyed() && process.platform === "win32") win.setTitleBarOverlay(titleBarColors());
  });
  win.loadFile(path.join(__dirname, "ui", "index.html"));
});
app.on("window-all-closed", () => app.quit());
