// The only way from the page to the app. The page gets no other part of Electron or Node.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("teletraan", {
  call: (name, ...args) => ipcRenderer.invoke("call", name, args),
  listen: (hear) => ipcRenderer.on("news", (_, news) => hear(news)),
});
