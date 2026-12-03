const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("roytools", {
  loadCatalog: () => ipcRenderer.invoke("roytools:catalog"),
  getVersion: () => ipcRenderer.invoke("roytools:version"),
  setTheme: theme => ipcRenderer.invoke("roytools:theme", theme)
});
