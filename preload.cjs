// The window's only door to the wallet: window.wallet.call(name, args), and two events. Nothing else is exposed.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('wallet', {
  call: (name, args) => ipcRenderer.invoke('w', String(name), args ?? {}),
  onLocked: (fn) => ipcRenderer.on('locked', (_e, why) => fn(String(why))),
  onLoginLink: (fn) => ipcRenderer.on('login-link', (_e, code) => fn(String(code).slice(0, 20000))),
  onProgress: (fn) => ipcRenderer.on('progress', (_e, n) => fn(Number(n))),
});
