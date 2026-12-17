// Runs in every frame of every view, before the page's own scripts.
// The browser's own sfwb:// pages get a bridge to the main process; websites get the fill-window, login and ad-skip scripts.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const LOGIN_WORLD = 1001;   // a separate script world: the page can't see or call anything in it

if (location.protocol === 'sfwb:') {
  contextBridge.exposeInMainWorld('sfwb', {
    invoke: (cmd, ...args) => ipcRenderer.invoke('sfwb', cmd, ...args),
    on: (channel, cb) => ipcRenderer.on('sfwb:' + channel, (_e, ...args) => cb(...args)),
  });
} else {
  const s = ipcRenderer.sendSync('sfwb:scripts');
  // fill.js replaces the Fullscreen API, so it must run in the page's own world, before the page does.
  webFrame.executeJavaScript(s.fill);
  if (s.login) {
    // login.js was written for WebKit's message handlers; this gives it the same shape, in its own world only.
    contextBridge.exposeInIsolatedWorld(LOGIN_WORLD, 'webkit', {
      messageHandlers: { sfwbLogin: { postMessage: msg => ipcRenderer.invoke('sfwb:login', msg) } },
    });
    webFrame.executeJavaScriptInIsolatedWorld(LOGIN_WORLD, [{ code: s.login }]);
  }
  if (s.adskip) webFrame.executeJavaScriptInIsolatedWorld(LOGIN_WORLD, [{ code: s.adskip }]);
}
