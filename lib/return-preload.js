// Preload for the "returning to Durv Software" splash window. It exposes two hooks to the page and nothing else.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('durvReturn', {
  onStart: (cb) => ipcRenderer.on('return:start', (_e, d) => cb(d || {})),   // the screen was just shown: play your intro
  onEnd: (cb) => ipcRenderer.on('return:end', (_e, d) => cb(d || {})),       // Durv Software is ready: play your outro ({ outMs })
})
