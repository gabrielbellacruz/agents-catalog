// Exposes a narrow, promise-based API to the renderer. No Node access leaks through.
const { contextBridge, ipcRenderer } = require("electron");

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) {
    const err = new Error(res.error);
    err.code = res.code;
    throw err;
  }
  return res.value;
}

contextBridge.exposeInMainWorld("agents", {
  envInfo: () => call("env:info"),
  saveSettings: (patch) => call("settings:save", patch),
  loadCatalog: (refresh) => call("catalog:load", refresh),
  install: (id, opts) => call("item:install", id, opts),
  uninstall: (id) => call("item:uninstall", id),
  state: () => call("state:get"),
  exportSkill: (id) => call("skill:export", id),
  login: () => call("auth:login"),
  openExternal: (url) => call("open:external", url),
  showInFolder: (p) => call("open:path", p),
});
