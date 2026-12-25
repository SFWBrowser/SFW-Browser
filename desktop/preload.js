// Runs in every frame of every view, before the page's own scripts.
// The browser's own sfwb:// pages get a bridge to the main process, plugin popups (sfwb-plugin://) the plugin API; websites get the fill-window, login, ad-skip and
// subtitle scripts, and Video Downloader's button while that plugin is on.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const LOGIN_WORLD = 1001;   // a separate script world: the page can't see or call anything in it

if (location.protocol === 'sfwb-plugin:') {
  // A plugin's popup: only the plugin API of plugins/SPEC.md. The main process tells plugins apart by the frame's address.
  const ask = (op, ...a) => ipcRenderer.invoke('sfwb-plugin', op, ...a);
  contextBridge.exposeInMainWorld('sfwb', {
    storage: { get: key => ask('storage.get', key), set: (key, value) => ask('storage.set', key, value) },
    settings: { get: () => ask('settings.get') },
    on: (event, fn) => ipcRenderer.on('sfwb-plugin:event', (_e, name, data) => { if (name === event) fn(data); }),
    call: (name, args) => ask('call', name, args),
  });
  // It sits on the toolbar's dark panel whatever the system's appearance, so it is drawn dark (and its frame stays clear).
  webFrame.insertCSS(':root { color-scheme: dark !important; }');
  // Escape closes the popup, as it closes the toolbar's other panels.
  addEventListener('keydown', e => { if (e.key === 'Escape') ask('close'); });
} else if (location.protocol === 'sfwb:') {
  contextBridge.exposeInMainWorld('sfwb', {
    invoke: (cmd, ...args) => ipcRenderer.invoke('sfwb', cmd, ...args),
    on: (channel, cb) => ipcRenderer.on('sfwb:' + channel, (_e, ...args) => cb(...args)),
  });
} else {
  const s = ipcRenderer.sendSync('sfwb:scripts');
  // fill.js replaces the Fullscreen API, so it must run in the page's own world, before the page does.
  webFrame.executeJavaScript(s.fill);
  // login.js and subs.js were written for WebKit's message handlers; this gives them the same shape, in their own world only.
  const handlers = {};
  if (s.login) handlers.sfwbLogin = { postMessage: msg => ipcRenderer.invoke('sfwb:login', msg) };
  if (s.subs) handlers.sfwbSubs = { postMessage: msg => ipcRenderer.invoke('sfwb:subs', msg) };
  if (s.video) handlers.sfwbVideo = { postMessage: msg => ipcRenderer.invoke('sfwb:video', msg) };
  // Video+ player: the host answers { off: true } while that plugin is off, so it can be turned on with the page open.
  if (s.login) handlers.sfwbPlus = { postMessage: msg => ipcRenderer.invoke('sfwb:plus', msg) };
  if (s.login || s.subs || s.video) contextBridge.exposeInIsolatedWorld(LOGIN_WORLD, 'webkit', { messageHandlers: handlers });
  for (const code of [s.login, s.adskip, s.subs, s.video, s.plus]) if (code) webFrame.executeJavaScriptInIsolatedWorld(LOGIN_WORLD, [{ code }]);
  if (s.login) ipcRenderer.on('sfwb:plus', (_e, what, ...a) => {
    const code = what === 'start' ? a[0] : ['run', 'config', 'next', 'off'].includes(what) ? `window.__sfwbPlus && __sfwbPlus.${what}(${a.map(x => JSON.stringify(x)).join()})` : '';
    if (code) webFrame.executeJavaScriptInIsolatedWorld(LOGIN_WORLD, [{ code }], what === 'run');   // a press on a button may start a video
  });
  // Video Downloader turned on or off with the page open: its button comes or goes.
  let bridged = !!s.video;
  ipcRenderer.on('sfwb:videoOn', (_e, code) => {
    if (!s.login) return;   // not a website's frame
    if (!bridged) contextBridge.exposeInIsolatedWorld(LOGIN_WORLD, '__sfwbVideoHost', { postMessage: msg => ipcRenderer.invoke('sfwb:video', msg) });
    bridged = true;
    webFrame.executeJavaScriptInIsolatedWorld(LOGIN_WORLD, [{ code }]);
  });
  ipcRenderer.on('sfwb:videoOff', () => webFrame.executeJavaScriptInIsolatedWorld(LOGIN_WORLD, [{ code: 'window.__sfwbVideo && __sfwbVideo.off()' }]));
}
