const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("lab", { hello: () => ipcRenderer.invoke("hello"), drawn: () => ipcRenderer.send("drawn") });
