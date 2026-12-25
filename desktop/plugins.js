// The plugin host (../plugins/SPEC.md): reads the plugin folders, keeps plugins.json (on/off, settings, storage), serves
// plugin files as sfwb-plugin://<id>/<file>, and answers the popups' window.sfwb calls. Official plugins have a module
// here named after their id; they start when turned on and stop when turned off.
const { app, ipcMain, webContents: allWebContents } = require('electron');
const fs = require('fs');
const path = require('path');
const lib = require('./lib');

const OFFICIAL = { 'fast-downloads': require('./fast-downloads'), 'video-downloader': require('./video-downloader'), 'video-plus': require('./video-plus') };
const STORAGE_LIMIT = 1 << 20;   // bytes of JSON a plugin may keep
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

// Packaged: resources/plugins; from source: the plugins folder beside desktop/.
const DIR = app.isPackaged ? path.join(process.resourcesPath, 'plugins') : path.join(__dirname, '..', 'plugins');
let plugins = [], state = {}, host = null;
const stateFile = () => path.join(app.getPath('userData'), 'plugins.json');
const byId = id => plugins.find(p => p.id === id);
const enabled = id => { const m = byId(id); return !!m && lib.pluginEnabled(m, state[id]); };
const settings = id => lib.pluginSettings(byId(id), state[id]?.settings);
const entry = id => (state[id] ||= {});

function save() { host.write(stateFile(), JSON.stringify(state)); }

/** Sends a host event to every open page of a plugin (its popup). */
function emit(id, event, data) {
  for (const wc of allWebContents.getAllWebContents()) {
    for (const f of wc.mainFrame?.framesInSubtree || []) if (f.url.startsWith(`sfwb-plugin://${id}/`)) f.send('sfwb-plugin:event', event, data);
  }
}

/** The Plugins pages get the list again (a plugin's own download moved, or it turned itself off). */
function pagesChanged() {
  for (const wc of allWebContents.getAllWebContents()) if (wc.getURL().startsWith('sfwb://plugins')) wc.send('sfwb:plugins', module.exports.list());
}

function start(id) {
  const mod = OFFICIAL[id];
  if (!mod || !byId(id)?.official) return;
  mod.start({
    helper: name => host.helper(byId(id).helpers[name]?.[{ win32: 'win', darwin: 'mac' }[process.platform] || process.platform] || name),
    route: host.route, settings: () => settings(id), emit: (e, d) => emit(id, e, d), changed: host.downloadsChanged, uniquePath: host.uniquePath,
    dir: path.join(DIR, id), openTab: host.openTab, pluginsChanged: host.pluginsChanged, setupChanged: pagesChanged,
    disable: () => { module.exports.setEnabled(id, false); pagesChanged(); }, write: host.write, dataFile: host.dataFile,
    storage: { get: k => entry(id).storage?.[k], set: (k, v) => { entry(id).storage = { ...entry(id).storage, [k]: v }; save(); } },
    ...host.forVideoPlus,
  });
}

/** Reads the plugin folders and plugins.json, and starts the official plugins that are on. */
function init(h) {
  host = h;
  try { state = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch { state = {}; }
  let folders = [];
  try { folders = fs.readdirSync(DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort(); } catch {}
  plugins = folders.map(f => {
    try { return lib.pluginManifest(JSON.parse(fs.readFileSync(path.join(DIR, f, 'plugin.json'), 'utf8')), f, f in OFFICIAL); } catch { return null; }
  }).filter(Boolean);
  for (const p of plugins) if (enabled(p.id)) start(p.id);
}

/** An icon as a data: URL, drawn by the host with the toolbar's colour (CSS mask). */
const icons = {};
function icon(m) {
  if (!m.icon) return null;
  try { return icons[m.id] ||= 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(DIR, m.id, m.icon)).toString('base64'); } catch { return null; }
}

/** sfwb-plugin://<id>/<file>: a plugin's own files. Its pages may load only their own files and may not connect anywhere. */
function serve(req) {
  const u = new URL(req.url), m = byId(u.host), rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (!m || !enabled(m.id) || !/^(?!.*\.\.)[\w.-]+(\/[\w.-]+)*$/.test(rel)) return new Response('Not found', { status: 404 });
  const f = path.join(DIR, m.id, rel);
  if (!fs.existsSync(f) || rel === 'plugin.json') return new Response('Not found', { status: 404 });
  return new Response(fs.readFileSync(f), { headers: {
    'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
    'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-ancestors sfwb://bar",
  } });
}

// window.sfwb in a popup (see preload.js). Only a plugin's own pages, shown in a toolbar, while the plugin is on.
ipcMain.handle('sfwb-plugin', async (e, op, ...a) => {
  const f = e.senderFrame;
  const id = f?.url.startsWith('sfwb-plugin://') ? new URL(f.url).host : null;
  if (!id || !enabled(id) || !host.isToolbar(e.sender)) throw new Error('refused');
  const m = byId(id);
  if (op === 'storage.get') return entry(id).storage?.[String(a[0])] ?? null;
  if (op === 'storage.set') {
    const storage = { ...entry(id).storage, [String(a[0])]: a[1] === undefined ? null : a[1] };
    if (JSON.stringify(storage).length > STORAGE_LIMIT) throw new Error('storage full');
    entry(id).storage = storage;
    save();
    return true;
  }
  if (op === 'settings.get') return settings(id);
  if (op === 'close') return host.closePopup(e.sender);
  if (op === 'call' && m.official && Object.hasOwn(OFFICIAL[id]?.calls || {}, a[0])) return OFFICIAL[id].calls[a[0]](a[1]);
  throw new Error('refused');
});

module.exports = {
  init, serve, enabled,
  /** A file of an official plugin that the browser's own pages use as well. */
  file: (id, name) => path.join(DIR, id, name),
  /** For the Plugins page. */
  list: () => plugins.map(m => ({ id: m.id, name: m.name, version: m.version, description: m.description, author: m.author, official: m.official,
    enabled: enabled(m.id), icon: icon(m), settings: m.settings.map(d => ({ ...d, value: settings(m.id)[d.key] })),
    setup: enabled(m.id) && m.official ? OFFICIAL[m.id]?.setup?.() ?? null : null })),
  /** For the toolbar: the plugins that are on and have a popup. */
  toolbar: () => plugins.filter(m => m.popup && enabled(m.id)).map(m => ({ id: m.id, name: m.name, icon: icon(m), popup: m.popup, size: m.popupSize })),
  setEnabled(id, on) {
    if (!byId(id) || enabled(id) === !!on) return;
    entry(id).enabled = !!on;
    save();
    if (on) start(id); else OFFICIAL[id]?.stop();
    host.pluginsChanged();
  },
  set(id, key, value) {
    const d = byId(id)?.settings.find(s => s.key === key);
    if (!d) throw new Error('unknown setting');
    entry(id).settings = { ...entry(id).settings, [key]: lib.pluginSettingValue(d, value) };
    save();
    if (enabled(id)) OFFICIAL[id]?.settingsChanged?.();
    return entry(id).settings[key];
  },
  /** A plugin's own download (Video Downloader's helpers), from the Plugins page: 'retry' or 'cancel'. */
  setup(id, action) {
    const calls = enabled(id) && byId(id).official ? OFFICIAL[id]?.calls : null;
    if (action === 'retry') calls?.retrySetup?.(); else if (action === 'cancel') calls?.cancelSetup?.();
  },
  /** The official module of a plugin while it is on and ready (its own download done), for the host's own hooks:
   *  downloads, magnet links, Video Downloader's button and library. */
  official: id => enabled(id) && byId(id).official && OFFICIAL[id].ready?.() !== false ? OFFICIAL[id] : null,
  routeChanged() { for (const m of plugins) if (enabled(m.id)) OFFICIAL[m.id]?.routeChanged?.(); },
  stopAll() { for (const m of plugins) if (enabled(m.id)) OFFICIAL[m.id]?.stop(); },
};
