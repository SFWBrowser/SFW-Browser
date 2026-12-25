// SFW Browser (SFWB) for Windows and Linux: a minimal browser. Only the page is visible; hover the top edge for
// tabs and the toolbar. The window's opacity is adjustable, it can stay on top, and a global panic shortcut
// pauses and hides everything. The macOS version (../*.swift) is the reference for how everything behaves.
const { app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain, protocol, session, screen, globalShortcut,
  shell, dialog, safeStorage, clipboard, net, powerMonitor, webContents: allWebContents } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const lib = require('./lib');
const importer = require('./import');
const adblock = require('./adblock');
const vpn = require('./vpn');
const plugins = require('./plugins');
const updates = require('./updates');
const hiding = require('./hiding');

if (process.env.SFWB_USER_DATA) app.setPath('userData', process.env.SFWB_USER_DATA);
if (updates.portable) {
  // Everything stays in the portable version's own folder. Windows encrypts cookies and passwords for one user on one
  // computer: anywhere else Chromium can't open their key and starts over with a new one, for good. So each computer has
  // a folder of its own for them, and a USB stick that was used elsewhere still has them when it comes back.
  const here = crypto.createHash('sha256').update(`${os.hostname()}\n${os.userInfo().username}`).digest('hex').slice(0, 12);
  const mine = path.join(updates.portable, 'computers', here);
  fs.mkdirSync(mine, { recursive: true });
  app.setPath('userData', updates.portable);
  app.setPath('sessionData', mine);
}
if (process.env.SFWB_DOWNLOADS) app.setPath('downloads', process.env.SFWB_DOWNLOADS);   // for the tests
if (process.env.SFWB_VIDEOS) app.setPath('videos', process.env.SFWB_VIDEOS);
// SFWB_HEADLESS, for the tests: nothing shows or takes the focus. Windows open off screen and can't be focused, there's
// no Dock icon and the app never becomes active; showing a window doesn't bring it forward, focusing one does nothing,
// maximize and full screen do nothing, and minimize and restore only hide and show it (with their events). Chromium keeps
// drawing the windows (--disable-backgrounding-occluded-windows), so screenshots and capturePage still work.
const HEADLESS = !!process.env.SFWB_HEADLESS;
// Only frameless windows that may be larger than the screen stay off it on macOS.
const OFFSCREEN = HEADLESS ? { x: -10000, y: -10000, frame: false, enableLargerThanScreen: true, focusable: false, skipTaskbar: true } : {};
if (HEADLESS) {
  const P = BaseWindow.prototype, showInactive = P.showInactive;   // BrowserWindow's too
  // macOS moves a child window (the subtitle copy) next to its parent's screen when it's shown: put it back at once,
  // transparent until then.
  P.show = P.showInactive = function () {
    const b = this.getBounds(), op = this.getOpacity();
    this.setOpacity(0); showInactive.call(this); this.setBounds(b); this.setOpacity(op);
  };
  P.focus = P.moveTop = P.maximize = P.unmaximize = P.setFullScreen = () => {};
  P.minimize = function () { if (!this.headlessMin) { this.headlessMin = true; this.hide(); this.emit('minimize'); } };
  P.restore = function () { if (this.headlessMin) { this.headlessMin = false; this.showInactive(); this.emit('restore'); } };
  P.isMinimized = function () { return !!this.headlessMin; };
  app.focus = () => {};
  Menu.prototype.popup = function (opts) { opts?.callback?.(); };   // a native menu would show at the pointer
  app.dock?.hide();
  app.setActivationPolicy?.('prohibited');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}
// SFWB_LOCAL_ONLY, for the tests: no host name resolves but this computer's, so pages and the ad blocker can't reach the
// internet (vpn.js keeps WARP and Tor on 127.0.0.1 too).
if (process.env.SFWB_LOCAL_ONLY && !app.commandLine.hasSwitch('host-resolver-rules')) {
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost');
}
// stream: saved videos (sfwb://offline/<id>) play and seek from the disk.
protocol.registerSchemesAsPrivileged([{ scheme: 'sfwb', privileges: { standard: true, secure: true, stream: true } },
  { scheme: 'sfwb-plugin', privileges: { standard: true, secure: true } }]);   // plugin popups, one origin per plugin
// Look like Chrome: some sites treat unknown browsers worse.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|SFWBrowser|sfw-browser)\/\S+/g, '');

const isMac = process.platform === 'darwin';
const PRELOAD = path.join(__dirname, 'preload.js');
const HOME = 'https://www.google.com';
const REPORT_URL = process.env.SFWB_REPORT_URL || 'https://sfwbrowser.vercel.app/api/report';   // the variable is for the tests
const BAR_HEIGHT = 62, BOOKMARKS_HEIGHT = 27, REVEAL_ZONE = 6;
const BLANK = 'data:text/html,<body style="background:%23000">';
// Linux: under Wayland a window can't read the pointer, move itself or stay on top; XWayland can.
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');
// No media session: the system's media controls (the Windows media flyout, MPRIS on Linux) would show the playing
// video's title and artwork, and keep showing them after panic.
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService,MediaDevicesSystemMonitorCaching');   // the last: a fresh list of sound outputs each time (hiding.js)
// WebRTC would otherwise send UDP around the VPN and show sites the real address.
app.on('web-contents-created', (_e, wc) => wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'));
// Sites get no camera, microphone, location, notifications, clipboard reading and so on, and no prompts for them; only
// fullscreen and clipboard writes. Links to other apps (zoommtg:, ms-settings: and the like) don't open, mailto: does.
function guardPermissions(s) {
  s.setPermissionRequestHandler((_wc, permission, cb, details) => {
    // Magnet links go to Fast Downloads when it's on and torrents are allowed; otherwise they do nothing.
    if (permission === 'openExternal' && /^magnet:/i.test(details.externalURL || '')) plugins.official('fast-downloads')?.magnet(details.externalURL);
    cb(lib.permissionAllowed(permission, details));
  });
  // The toolbar's own page may read the names of the sound outputs (hiding.js); no page can use a microphone or camera.
  s.setPermissionCheckHandler((_wc, permission, origin) => lib.permissionAllowed(permission) || (permission === 'media' && /^sfwb:\/\/bar\/?$/.test(origin || '')));
}
app.on('session-created', guardPermissions);
const script = name => fs.readFileSync(path.join(__dirname, 'inject', name), 'utf8');
const SCRIPTS = { fill: script('fill.js'), login: script('login.js'), adskip: script('adskip.js'), subs: script('subs.js') };
const SCRIPT_WORLD = 1001;   // preload.js runs login.js, adskip.js and subs.js in this world

// MARK: storage (JSON files in the user data folder)

const file = name => path.join(app.getPath('userData'), name);
const passwordFile = () => path.join(app.getPath('sessionData'), 'passwords.bin');   // the same folder, but for the portable version
function load(name, fallback) {
  let text;
  try { text = fs.readFileSync(file(name), 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); } catch {
    // Kept aside, not overwritten by the next save, in case it can be repaired.
    try { fs.renameSync(file(name), file(`${name}.corrupt-${Date.now()}`)); } catch {}
    return fallback;
  }
}
const timers = {};
function writeNow(name) {
  clearTimeout(timers[name]);
  delete timers[name];
  writeFileSafe(file(name + '.json'), JSON.stringify(store[name]));
}
/** Writes through a temporary file, so a crash never leaves half a file. On Windows the rename can fail for a moment
 *  while an antivirus or the search indexer has the file open: then it writes the file in place. Never throws. */
function writeFileSafe(f, data, mode) {
  try {
    fs.writeFileSync(f + '.tmp', data, mode ? { mode } : undefined);
    try { fs.renameSync(f + '.tmp', f); } catch { fs.writeFileSync(f, data, mode ? { mode } : undefined); fs.rmSync(f + '.tmp', { force: true }); }
  } catch (e) { console.error('could not save', f, e.message); }
}
/** Saves a store a moment later, so bursts of changes become one write. */
function dirty(name, ms = 400) {
  if (!timers[name]) timers[name] = setTimeout(() => writeNow(name), ms);
}
function flush() { for (const name of Object.keys(timers)) writeNow(name); }
let store, S;   // S: settings

// Passwords: one list, encrypted with the system's key store (DPAPI on Windows, the keyring on Linux).
const passwords = {
  list() {
    // Only a missing file means no passwords. Anything else (the key store locked or changed) throws, so a save can't
    // overwrite the passwords it couldn't read.
    let raw;
    try { raw = fs.readFileSync(passwordFile()); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    return JSON.parse(safeStorage.decryptString(raw));
  },
  write(list) {
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text')) {
      throw new Error("There's no system key store to encrypt passwords with (on Linux: GNOME Keyring or KWallet).");
    }
    writeFileSafe(passwordFile(), safeStorage.encryptString(JSON.stringify(list)), 0o600);
  },
  /** Adds or updates logins; returns how many were saved. */
  save(logins) {
    const list = this.list();
    let n = 0;
    for (const l of logins) {
      const host = lib.passwordHost(l.url), scheme = lib.passwordScheme(l.url);
      if (!host || !l.password) continue;
      const have = list.find(x => lib.passwordFor(x, host, scheme) && x.username === l.username);
      if (have) { have.password = l.password; have.scheme = scheme; } else list.push({ host, scheme, username: l.username, password: l.password });
      n++;
    }
    this.write(list);
    return n;
  },
  accounts: (host, scheme) => { try { return passwords.list().filter(x => lib.passwordFor(x, host, scheme)).map(x => x.username).sort(); } catch { return []; } },
  password: (host, scheme, user) => { try { return passwords.list().find(x => lib.passwordFor(x, host, scheme) && x.username === user)?.password ?? null; } catch { return null; } },
};

// Longer addresses (a page can push megabytes into one) are kept in neither the history nor the saved session.
const keepURL = u => /^https?:/.test(u) && u.length <= 4096;
function addHistory(url, title) {
  if (!keepURL(url)) return;
  const h = store.history, last = h[h.length - 1];
  if (last && last.url === url) {
    if (last.title === title) return;
    last.title = title;
    dirty('history', 5000);   // pages that keep changing their title (counters, tickers) mustn't rewrite the file each time
    return;
  }
  h.push({ url, title, date: Date.now() });
  if (h.length > 5000) h.splice(0, h.length - 5000);
  dirty('history');
}
/** A new title renames the page's latest entry; it never adds one (pages that tick their title would push out the history). */
function historyTitle(url, title) {
  const e = keepURL(url) && store.history.findLast(h => h.url === url);
  if (!e || e.title === title) return;
  e.title = title;
  dirty('history', 5000);
}
const candidates = () => lib.bmLinks(store.bookmarks).map(b => b.url).concat(store.history.map(h => h.url).reverse());

// MARK: bookmarks (a tree in lib.js; the root is the bookmarks bar)

const barShown = () => S.bookmarksBar ?? true;
const bookmarkFor = url => lib.bmLinks(store.bookmarks).find(b => b.url === url);
const webURL = u => typeof u === 'string' && /^https?:\/\//i.test(u);
let lastRemoved = null;   // for undo in the bookmark manager
/** Saves, and shows the change in every toolbar (its bar and star) and bookmark manager. */
function bookmarksChanged() {
  dirty('bookmarks');
  for (const w of wins) { w.bar.webContents.send('sfwb:bookmarks', store.bookmarks); w.pushState(); }
  for (const wc of allWebContents.getAllWebContents()) if (wc.getURL().startsWith('sfwb://bookmarks')) wc.send('sfwb:bookmarks', store.bookmarks);
}
function toggleBookmarksBar() {
  S.bookmarksBar = !barShown();
  dirty('settings');
  for (const w of wins) { w.barState({ busy: w.barBusy }); w.pushState(); }
}

// MARK: downloads

const downloads = [];
let downloadsTimer = null;
function downloadsChanged() {
  if (downloadsTimer) return;
  downloadsTimer = setTimeout(() => {
    downloadsTimer = null;
    for (const wc of allWebContents.getAllWebContents()) if (wc.getURL().startsWith('sfwb://downloads')) wc.send('sfwb:downloads', downloadList());
  }, 300);
}
// Fast Downloads' states, as the Downloads page shows them, and what can be done with each.
const FAST_STATES = { active: 'Downloading', waiting: 'Queued', paused: 'Paused', held: 'Waiting for the VPN', complete: 'Done', error: 'Failed' };
const FAST_ACTIONS = { active: ['pause', 'cancel'], waiting: ['pause', 'cancel'], held: ['pause', 'cancel'], paused: ['resume', 'cancel'], error: ['resume', 'cancel'], complete: [] };
/** The built-in downloads and Fast Downloads' together, oldest first. Each has a key the page sends back. */
const downloadList = () => [
  ...downloads.map((d, i) => ({ key: 'b' + i, name: d.name, state: d.state, progress: d.total ? d.received / d.total : 0, speed: 0, actions: [], started: d.started })),
  ...(plugins.official('fast-downloads')?.list().downloads || []).map(d => ({ key: 'f' + d.id, name: d.name,
    state: d.state === 'error' && d.error ? `Failed: ${d.error}` : FAST_STATES[d.state] || d.state, progress: d.total ? d.done / d.total : 0,
    speed: d.speed, actions: FAST_ACTIONS[d.state] || [], started: d.started })),
].sort((a, b) => a.started - b.started);
/** A free file name in dir: "name (1).ext" and so on. `taken`: names already promised to downloads not on disk yet. */
function uniquePath(dir, name, taken = () => false) {
  const ext = path.extname(name), base = path.basename(name, ext);
  let p = path.join(dir, name);
  for (let n = 1; fs.existsSync(p) || taken(p); n++) p = path.join(dir, `${base} (${n})${ext}`);
  return p;
}
function onDownload(e, item, wc) {
  // Fast Downloads, when it's on, takes the download; the built-in one is cancelled before it writes anything.
  if (plugins.official('fast-downloads')?.take(item, wc)) { e.preventDefault(); closeDownloadTab(wc); downloadsChanged(); return; }
  const dest = uniquePath(app.getPath('downloads'), item.getFilename());
  item.setSavePath(dest);
  const d = { name: path.basename(dest), path: dest, state: 'Downloading', received: 0, total: item.getTotalBytes(), started: Date.now() };
  downloads.push(d);
  item.on('updated', () => { d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); downloadsChanged(); });
  item.once('done', (_, state) => { d.state = { completed: 'Done', cancelled: 'Cancelled' }[state] || 'Failed'; downloadsChanged(); });
  downloadsChanged();
  closeDownloadTab(wc);
}
/** A tab opened only for a download has nothing to show: close it. */
function closeDownloadTab(wc) {
  const w = owner.get(wc);
  if (w && w.tabs.length > 1 && ['', 'about:blank'].includes(wc.getURL())) {
    const t = w.tabs.find(t => t.webContents === wc);
    if (t) setImmediate(() => w.closeTab(w.tabs.indexOf(t)));
  }
}

// MARK: windows

const wins = new Set();
const owner = new WeakMap();   // webContents -> Win
const tabURL = v => v.pending || v.webContents.getURL();   // pending: a restored tab not loaded yet (see addTab)
const closedTabs = [];
let panicked = false;
const hiddenByPanic = [];
let lastWin = null;

// Mobile sites: a tab that says it's Chrome on an Android phone. The user agent alone isn't enough: Chromium also tells
// pages, in navigator.userAgentData, that it runs on a computer, and only the debugger's override changes that.
const CHROME = process.versions.chrome.split('.')[0], PHONE_WIDTH = 430;
const PHONE_UA = `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME}.0.0.0 Mobile Safari/537.36`;
function setMobile(v, on) {
  const wc = v.webContents;
  v.mobile = on;
  wc.setUserAgent(on ? PHONE_UA : app.userAgentFallback);
  try {
    if (on && !wc.debugger.isAttached()) wc.debugger.attach('1.3');
    if (!wc.debugger.isAttached()) return;
    wc.debugger.sendCommand('Emulation.setUserAgentOverride', on ? { userAgent: PHONE_UA, platform: 'Linux armv81', userAgentMetadata: {
      brands: [{ brand: 'Chromium', version: CHROME }, { brand: 'Not:A-Brand', version: '99' }], platform: 'Android', platformVersion: '10.0.0', architecture: '', model: 'K', mobile: true } }
      : { userAgent: '' }).catch(() => {});
    if (!on) wc.debugger.detach();
  } catch (e) { console.error('mobile site:', e.message); }   // the user agent still says phone
}

// The private tabs' session: in memory only, shared by the private tabs open now, and gone with the last of them. On the
// same route and with the same ad blocker as the other tabs; its first page waits until it is.
let secret = null, secrets = 0;   // { ses, ready }
function privateSession() {
  if (!secret) {
    const ses = session.fromPartition(`private-${process.pid}-${++secrets}`);   // no "persist:": nothing is written to the disk
    ses.on('will-download', onDownload);
    adblock.attach(ses);
    secret = { ses, ready: vpn.attach(ses) };
  }
  return secret;
}
function privateTabClosed() {
  if (!secret || [...wins].some(w => w.tabs.some(t => t.secret))) return;
  const { ses } = secret;
  secret = null;
  vpn.detach(ses);
  ses.clearStorageData().catch(() => {});
  ses.clearCache().catch(() => {});
}

function viewFor(url, transparent, ses) {
  const v = new WebContentsView({ webPreferences: { ...(ses && { session: ses }), preload: PRELOAD, sandbox: true, nodeIntegrationInSubFrames: true } });
  if (transparent) v.setBackgroundColor('#00000000');
  if (url) v.webContents.loadURL(url);
  return v;
}

/** Restores saved bounds only when they're still on a screen. */
function savedBounds() {
  const b = S.bounds;
  if (!b) return { width: 960, height: 620 };
  const a = screen.getDisplayMatching(b).workArea;
  const overlap = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) > 50 && Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y) > 50;
  return overlap ? b : { width: b.width, height: b.height };
}

class Win {
  /** restored: the saved session's titles. Its tabs load when first selected, showing those titles until then. mobile: which
   *  of the tabs show mobile sites. */
  constructor(urls, selected = 0, restored = null, mobile = []) {
    const bounds = lastWin && wins.size ? { ...lastWin.win.getBounds(), x: lastWin.win.getBounds().x + 24, y: lastWin.win.getBounds().y + 24 } : savedBounds();
    this.win = new BaseWindow({ ...bounds, ...OFFSCREEN, minWidth: 220, minHeight: 140, frame: false, show: false, backgroundColor: '#000000', title: 'SFW Browser' });
    this.win.setContentProtection(!!S.hideFromCapture);
    this.pinned = !!S.onTop;
    this.clickThrough = this.ignoring = false;   // never on at launch; ignoring: whether the window lets clicks through now
    this.pointerOver = false;
    this.previewHover = null;   // which opacity the open panel shows, wherever the pointer is
    this.tabs = [];
    this.current = 0;
    this.barShown = false;
    this.barBusy = false;
    this.barHeight = this.baseHeight();
    this.cover = this.readyCover = null;
    this.bar = viewFor('sfwb://bar', true);
    this.find = viewFor('sfwb://find', true);
    for (const v of [this.bar, this.find]) {
      owner.set(v.webContents, this);
      v.webContents.on('before-input-event', (e, i) => this.key(e, i));
      v.setVisible(false);
      this.win.contentView.addChildView(v);
    }
    const sel = Math.min(Math.max(0, selected), Math.max(0, urls.length - 1));
    (urls.length ? urls : [null]).forEach((u, i) => this.addTab(u, false, i, restored && i !== sel && { title: typeof restored[i] === 'string' ? restored[i] : '' }, false, mobile.includes(i)));
    this.select(sel);

    this.setOpacity(S.opacity ?? 1);
    this.applyTop();
    this.win.on('resize', () => this.layout());
    this.win.on('enter-full-screen', () => this.setThrough(false));
    const saveBounds = this.saveBounds = () => { if (!this.win.isFullScreen() && !this.win.isMinimized() && !this.win.isMaximized()) { S.bounds = this.win.getBounds(); dirty('settings'); } };
    this.win.on('resized', saveBounds);
    this.win.on('moved', saveBounds);
    this.win.on('focus', () => { lastWin = this; });
    // Restoring a window that panic minimized brings everything back, as the shortcut would.
    this.win.on('restore', () => { if (panicked) togglePanic(); else { this.updateSubs(); this.applyThrough(); } });
    // The opaque subtitle copy goes the moment the window does, and comes back with it.
    this.win.on('minimize', () => { this.hideSubs(); this.hideThrough(); });
    this.win.on('hide', () => { this.hideSubs(); this.hideThrough(); });
    this.win.on('show', () => { this.updateSubs(); this.applyThrough(); });
    this.win.on('move', () => { this.layoutSubs(); this.layoutThrough(); });
    this.win.on('close', () => this.saveSession(true));
    this.win.on('closed', () => this.closed());
    // Windows: a right-click on the toolbar's drag area shows the tab bar menu, not the system one.
    this.win.on('system-context-menu', e => { e.preventDefault(); this.tabMenu(); });
    // Poll the pointer: works while another app is active, where mouse events don't arrive.
    this.timer = setInterval(() => this.poll(), 80);
    wins.add(this);
    lastWin = this;
    this.prepareCover();
    this.layout();
    hiding.apply(S, wins, panicked, this);
    this.win.show();
    plugins.official('video-plus')?.floatChanged();
  }

  get tab() { return this.tabs[this.current]; }
  get wc() { return this.tab.webContents; }

  layout() {
    const { width: w, height: h } = this.win.getContentBounds();
    const full = { x: 0, y: 0, width: w, height: h };
    this.shown?.setBounds(full);
    this.bar.setBounds({ x: 0, y: 0, width: w, height: this.barHeight });
    this.find.setBounds({ x: Math.max(0, w - 350), y: 10, width: Math.min(340, w), height: 44 });
    this.note?.setBounds({ x: Math.max(0, Math.round((w - 260) / 2)), y: Math.max(0, h - 50), width: Math.min(260, w), height: 36 });
    this.cover?.setBounds(full);
    this.readyCover?.setBounds(full);
    this.layoutSubs();
    this.layoutThrough();
  }

  // MARK: tabs
  /** lazy: { title }: the tab is only a placeholder, with no page and no process, until it's first selected. */
  addTab(url, select = true, index = this.tabs.length, lazy = false, hidden = false, mobile = false) {
    const v = url && lazy ? { pending: url, pendingTitle: lazy.title, mobile } : this.tabView(hidden, mobile);
    this.tabs.splice(index, 0, v);
    if (index <= this.current && this.tabs.length > 1) this.current++;
    if (url && hidden) secret.ready.then(() => v.webContents?.loadURL(url)).catch(() => {});
    else if (url && !lazy) v.webContents.loadURL(url);
    if (select) this.select(index); else this.pushState();
    return v;
  }

  /** hidden: a private tab's. */
  tabView(hidden = false, mobile = false) {
    const v = viewFor(null, false, hidden && privateSession().ses);
    v.secret = hidden;
    if (mobile) setMobile(v, true);
    const wc = v.webContents;
    owner.set(wc, this);
    wc.on('before-input-event', (e, i) => this.key(e, i));
    // Pages that failed while the VPN was connecting load again once it's up (see app.whenReady).
    wc.on('did-fail-load', (_e, code, _d, url, main) => { if (main && code !== -3) wc.failedLoad = url; });
    // Cleared when a new load starts, not when it finishes: the error page of a failed load finishes loading too.
    wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) wc.failedLoad = null; });
    // target=_blank and window.open: a new tab next to this one; Ctrl+click and middle-click: in the background.
    // Websites can't open the browser's own pages.
    const internal = u => /^sfwb(-plugin)?:/.test(u) && !wc.getURL().startsWith('sfwb:');
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (!internal(url) && !adblock.isAdPopup(url, wc.getURL())) this.addTab(url, disposition !== 'background-tab', this.tabs.indexOf(v) + 1, false, hidden, v.mobile);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, u) => { if (internal(u)) e.preventDefault(); });
    wc.on('will-redirect', (e, u) => { if (internal(u)) e.preventDefault(); });
    wc.on('did-navigate', (_e, u) => { if (!hidden) addHistory(u, wc.getTitle()); this.changed(v); });
    wc.on('did-navigate-in-page', (_e, u, main) => { if (main) { if (!hidden) addHistory(u, wc.getTitle()); this.changed(v); } });
    wc.on('page-title-updated', (_e, title) => { if (!hidden) historyTitle(wc.getURL(), title); this.changed(v); });
    wc.on('found-in-page', (_e, r) => this.find.webContents.send('sfwb:found', r));
    wc.on('render-process-gone', (_e, d) => { if (d.reason === 'crashed') wc.reload(); });
    wc.on('context-menu', (_e, p) => this.pageMenu(v, p));
    // A bookmark of this page takes its icon.
    wc.on('page-favicon-updated', (_e, icons) => {
      const icon = icons.find(i => webURL(i) || (i.startsWith('data:image/') && i.length < 20000));
      wc.favicon = icon;
      const b = icon && !hidden && bookmarkFor(wc.getURL());
      if (b && b.icon !== icon) { b.icon = icon; bookmarksChanged(); }
    });
    // A click on the page closes the toolbar's popovers (focus alone can't tell: a reload moves it to the page too).
    wc.on('input-event', (_e, i) => { if (i.type === 'mouseDown' && this.barBusy) this.bar.webContents.send('sfwb:pageClick'); });
    return v;
  }

  select(i) {
    if (!this.tabs[i]) return;
    // The tab that was shown leaves the window: its page is then hidden (document.hidden) and its timers slow down.
    if (this.shown) this.win.contentView.removeChildView(this.shown);
    this.current = i;
    if (this.tab.pending) { const url = this.tab.pending; this.tabs[i] = this.tabView(false, this.tab.mobile); this.wc.loadURL(url); }
    this.shown = this.tab;
    this.win.contentView.addChildView(this.shown, 0);   // below the toolbar and covers
    this.layout();
    this.pushState();
    this.updateSubs();
    if (['', 'about:blank'].includes(this.wc.getURL()) && !this.wc.isLoading()) this.focusAddress(); else this.wc.focus();
  }

  closeTab(i) {
    const v = this.tabs[i];
    if (!v) return;
    const u = tabURL(v);
    if (/^https?:/.test(u) && !v.secret) closedTabs.push(u);
    if (v === this.shown) { this.win.contentView.removeChildView(v); this.shown = null; }
    this.tabs.splice(i, 1);
    v.webContents?.close();
    if (v.secret) privateTabClosed();
    if (!this.tabs.length) { this.saveSession(true); this.win.close(); return; }
    if (i < this.current) this.current--;
    else if (i === this.current) { this.current = Math.min(i, this.tabs.length - 1); this.select(this.current); return; }
    this.pushState();
  }

  /** Closes the private tabs; a window with no others keeps an empty tab. */
  closePrivateTabs() {
    const mine = this.tabs.filter(t => t.secret);
    if (mine.length && mine.length === this.tabs.length) this.addTab(null, false);
    for (const t of mine) this.closeTab(this.tabs.indexOf(t));
  }

  changed(v) {
    if (v === this.tab) this.pushState(); else this.pushTabs();
  }

  /** The session to restore is the last window's: with several open, none saves until only one is left. Written only
   *  when its addresses or selection change. */
  saveSession(final = false) {
    if (wins.size !== 1 || !wins.has(this)) return;
    // Web pages only; the selected index counts among those. Titles alone changing saves only at the end (some tick).
    const keep = this.tabs.map(t => !t.secret && keepURL(tabURL(t)));
    const kept = this.tabs.filter((_, i) => keep[i]), tabs = kept.map(tabURL), titles = kept.map(t => this.tabTitle(t));
    const selected = keep.slice(0, this.current).filter(Boolean).length, mobile = kept.flatMap((t, i) => t.mobile ? [i] : []);
    if (S.lastSelected === selected && JSON.stringify(S.lastMobile || []) === JSON.stringify(mobile) && JSON.stringify(S.lastTabs) === JSON.stringify(tabs) && (!final || JSON.stringify(S.lastTitles) === JSON.stringify(titles))) return;
    Object.assign(S, { lastTabs: tabs, lastTitles: titles, lastSelected: selected, lastMobile: mobile });
    dirty('settings');
  }

  tabTitle(t) {
    if (t.pending) return t.pendingTitle || lib.site(t.pending) || t.pending;
    const wc = t.webContents, url = wc.getURL(), title = wc.getTitle();
    return title && title !== url && title !== 'about:blank' ? title : lib.site(url) || (url.startsWith('sfwb:') ? url : t.secret ? 'Private Tab' : 'New Tab');
  }

  pushTabs() {
    this.bar.webContents.send('sfwb:tabs', { tabs: this.tabs.map(t => this.tabTitle(t)), current: this.current, secret: this.tabs.map(t => !!t.secret) });
    this.saveSession();
  }

  /** Everything the toolbar shows. */
  pushState() {
    if (!this.tab?.webContents) return;
    const url = this.wc.getURL();
    const site = lib.site(url);
    const on = adblock.activeFor(url);
    const enabled = S.adblock ?? true;
    this.bar.webContents.send('sfwb:state', {
      url: url === 'about:blank' ? '' : url,
      shield: { on, site, vpnDown: vpn.down(), tip: (vpn.down() ? "The VPN isn't connected: pages wait until it is. " : '') + (!enabled ? 'The ad blocker is off.' : on ? `Blocking ads${site ? ' on ' + site : ''}.`
        : `Ads are allowed on ${site || 'this site'}.`) + ' Click for the ad blocker, VPN and DNS.' },
      onTop: this.pinned, mobile: !!this.tab.mobile,
      bookmarksBar: barShown(), canBookmark: webURL(url), bookmarked: !!bookmarkFor(url),
      plugins: plugins.toolbar(), hideFromCapture: !!S.hideFromCapture,
    });
    this.pushOpacity();
    this.pushTabs();
  }

  tabMenu() {
    const t = [
      { label: 'New Tab', click: () => this.newTab() },
      { label: 'New Private Tab', click: () => this.newPrivateTab() },
      { label: 'Reopen Closed Tab', enabled: closedTabs.length > 0, click: () => this.reopenTab() },
      { type: 'separator' },
      { label: 'History', click: () => this.showPage('history') },
      { label: 'Bookmark Manager', click: () => this.showPage('bookmarks') },
      { label: barShown() ? 'Hide Bookmarks Bar' : 'Show Bookmarks Bar', click: () => { toggleBookmarksBar(); this.showBar(); } },
      { label: 'Downloads', click: () => this.showPage('downloads') },
      { label: 'Find on Page', click: () => this.showFind() },
      { label: 'Mobile Site', type: 'checkbox', checked: !!this.tab.mobile, click: () => this.toggleMobile() },
      { type: 'separator' },
      { label: 'Import from Another Browser…', click: () => openImport(false) },
      { label: 'Import Passwords from CSV…', click: () => importCSV(this.win) },
      { label: 'Export Passwords to CSV…', click: () => exportCSV(this.win) },
      { type: 'separator' },
      // Linux has no way to keep a window out of captures: shown, but off and greyed out.
      { label: 'Hide from Screen Sharing and Recordings', type: 'checkbox', checked: !!S.hideFromCapture, enabled: process.platform !== 'linux', click: () => setHideFromCapture(!S.hideFromCapture) },
      { type: 'separator' },
      { label: 'Plugins…', click: () => this.showPage('plugins') },
      { label: 'Settings…', click: () => openSettings(false) },
      { label: 'Report a Problem…', click: () => openReport(this) },
    ];
    this.menuOpen = true;
    Menu.buildFromTemplate(t).popup({ window: this.win, callback: () => { this.menuOpen = false; } });
  }

  pageMenu(v, p) {
    const wc = v.webContents, t = [];
    if (p.linkURL) {
      if (!p.linkURL.startsWith('sfwb:') || wc.getURL().startsWith('sfwb:')) t.push({ label: 'Open Link in New Tab', click: () => this.addTab(p.linkURL, false, this.tabs.indexOf(v) + 1, false, v.secret, v.mobile) });
      if (!v.secret && webURL(p.linkURL)) t.push({ label: 'Open Link in New Private Tab', click: () => this.addTab(p.linkURL, false, this.tabs.indexOf(v) + 1, false, true) });
      t.push(
        { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
    }
    if (p.mediaType === 'image') t.push({ label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) }, { type: 'separator' });
    if (p.isEditable) t.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
    else if (p.selectionText) t.push({ role: 'copy' }, { type: 'separator' });
    t.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() });
    Menu.buildFromTemplate(t).popup({ window: this.win });
  }

  newTab() { this.addTab(null, true, this.current + 1); }
  newPrivateTab() { this.addTab(null, true, this.current + 1, false, true); }
  reopenTab() { const u = closedTabs.pop(); if (u) this.addTab(u, true, this.current + 1); }
  nextTab(d = 1) { this.select((this.current + d + this.tabs.length) % this.tabs.length); }

  showPage(name) {
    const i = this.tabs.findIndex(t => tabURL(t).startsWith(`sfwb://${name}`));
    if (i >= 0) { this.select(i); this.wc.reload(); } else this.addTab(`sfwb://${name}`, true, this.current + 1);
  }

  /** Ctrl+D: the star's panel, as if the star were clicked. */
  starPanel() {
    if (!webURL(this.wc.getURL())) { shell.beep(); return; }
    this.showBar();
    this.bar.webContents.focus();
    this.bar.webContents.send('sfwb:star');
  }
  /** Bookmarks the page (on the bar, at the end) unless it is already; returns its bookmark. */
  bookmarkPage() {
    const url = this.wc.getURL();
    if (!webURL(url)) return null;
    let b = bookmarkFor(url), added = false;
    if (!b) {
      b = lib.bmAdd(store.bookmarks, 'bar', { title: this.wc.getTitle() || url, url, icon: this.wc.favicon });
      added = true;
      bookmarksChanged();
    }
    return { id: b.id, title: b.title, parent: lib.bmFind(store.bookmarks, b.id).parent.id, added };
  }
  openURL(url, background) {
    if (!webURL(url)) return;
    if (background) this.addTab(url, false, this.current + 1, false, !!this.tab.secret); else { this.wc.loadURL(url); this.wc.focus(); }
  }

  // MARK: toolbar
  go(text) {
    const url = lib.toURL(text, candidates());
    if (!url) return;
    this.wc.loadURL(url);
    this.wc.focus();
  }

  focusAddress() {
    this.showBar();
    this.bar.webContents.focus();
    this.bar.webContents.send('sfwb:focusAddress');
  }

  toggleShield() {
    const site = lib.site(this.wc.getURL());
    if (!(S.adblock ?? true)) S.adblock = true;
    else if (site) {
      const entry = lib.allowedEntry(site, S.adblockAllow || []) || site;
      const list = S.adblockAllow || [];
      S.adblockAllow = list.includes(entry) ? list.filter(x => x !== entry) : [...list, entry].sort();
    } else { shell.beep(); return; }
    dirty('settings');
    adChanged();
    const panelFocused = this.bar.webContents.isFocused();
    this.wc.reload();   // this moves the focus to the page; the shield panel keeps it
    if (panelFocused) this.wc.once('did-navigate', () => { if (this.barBusy) this.bar.webContents.focus(); });
  }

  setOpacity(v) {
    if (!Number.isFinite(v)) return;
    this.baseOpacity = S.opacity = Math.min(1, Math.max(S.minOpacity ?? 0.5, v));
    dirty('settings');
    this.applyOpacity();
  }
  /** The opacity the window should have now: its own, or the one under the pointer. */
  get wantedOpacity() {
    if (this.cover) return 1;
    return S.hoverOn && (this.previewHover ?? this.pointerOver) ? Math.max(S.minOpacity ?? 0.5, S.hoverOpacity ?? 1) : this.baseOpacity;
  }
  applyOpacity(fade = false) {
    clearInterval(this.fade);
    const to = this.wantedOpacity, from = this.win.getOpacity();
    if (fade && Math.abs(to - from) > 0.01) {
      let n = 0;
      this.fade = setInterval(() => { if (++n === 8) clearInterval(this.fade); this.win.setOpacity(from + (to - from) * n / 8); }, 18);
    } else this.win.setOpacity(to);   // no effect on Linux
    if (this.tab) this.updateSubs();
  }
  setPointerOver(over) {
    if (over === this.pointerOver) return;
    this.pointerOver = over;
    this.applyOpacity(true);
  }
  /** What the opacity panel shows, in the toolbar and in the window that stays while clicks go through. */
  pushOpacity() {
    const s = { opacity: this.baseOpacity, minOpacity: S.minOpacity ?? 0.5, hoverOn: !!S.hoverOn, hover: Math.max(S.minOpacity ?? 0.5, S.hoverOpacity ?? 1),
      through: this.clickThrough, canFade: process.platform !== 'linux' };
    for (const wc of [this.bar.webContents, this.through?.webContents]) if (wc && !wc.isDestroyed()) wc.send('sfwb:opacity', s);
  }

  // MARK: clicks go through the window to the app behind. The opacity button stays, as a small window of its own over it
  // (pages/through.html): the only part that takes clicks, so that this can be turned off.
  setThrough(on) {
    if (on && this.win.isFullScreen()) { shell.beep(); on = false; }   // nothing behind to click
    if (on === this.clickThrough) { this.pushOpacity(); return; }
    this.clickThrough = on;
    this.throughIsOpen = on;   // the panel stays open, moving to the button that can be clicked now
    if (on) {
      this.closeFind();
      this.bar.webContents.send('sfwb:pageClick');
      this.barBusy = false;
      this.hideBar();
      this.setPointerOver(false);
    } else {
      this.showBar();
      this.bar.webContents.send('sfwb:openOpacity');
    }
    this.applyThrough();
    if (on) this.throughReady.then(() => this.clickThrough && this.through.webContents.send('sfwb:throughOpen', true)).catch(() => {});
    this.pushOpacity();
  }
  /** Not while the panic page covers the window (it's there to be used), nor while panic hides it. */
  applyThrough() {
    const on = this.clickThrough && !this.cover && !panicked;
    if (on !== this.ignoring) { this.ignoring = on; this.win.setIgnoreMouseEvents(on); this.applyOpacity(); }
    this.applyTop();
    if (!on || !this.win.isVisible() || this.win.isMinimized()) { this.hideThrough(); return; }
    if (!this.through || this.through.isDestroyed()) {
      this.through = new BrowserWindow({ ...OFFSCREEN, width: 30, height: 30, parent: this.win, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
        focusable: false, skipTaskbar: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, title: 'Opacity', webPreferences: { preload: PRELOAD, sandbox: true } });
      owner.set(this.through.webContents, this);
      this.throughReady = this.through.webContents.loadURL('sfwb://through');
    }
    this.layoutThrough();
    const t = this.through;
    this.throughReady.then(() => { if (!t.isDestroyed() && this.ignoring && !t.isVisible() && this.win.isVisible()) t.showInactive(); }).catch(() => {});
  }
  hideThrough() { if (this.through && !this.through.isDestroyed() && this.through.isVisible()) this.through.hide(); }
  /** Over the toolbar's own button (52 px from the right edge, 44 px down), and on the screen. */
  layoutThrough() {
    if (!this.through || this.through.isDestroyed() || !this.ignoring) return;
    const b = this.win.getContentBounds(), a = screen.getDisplayMatching(b).workArea, open = this.throughIsOpen;
    const width = open ? 270 : 30, height = open ? (process.platform === 'linux' ? 118 : 222) : 30;
    let right = b.x + Math.max(30, b.width - 37), y = b.y + Math.min(29, Math.max(0, b.height - 30));
    if (!HEADLESS) { right = Math.max(a.x + width, Math.min(right, a.x + a.width)); y = Math.max(a.y, Math.min(y, a.y + a.height - height)); }
    this.through.setBounds({ x: right - width, y, width, height });
    this.through.setAlwaysOnTop(true, 'floating');
  }
  openThrough(on) {
    this.throughIsOpen = on;
    if (!on) this.previewDone();
    this.layoutThrough();
  }
  /** The panel closed: the window shows the opacity for where the pointer is again. */
  previewDone() { if (this.previewHover !== null) { this.previewHover = null; this.applyOpacity(true); } }
  /** On top when pinned, and while clicks go through: a click on the app behind would bring it over the window. */
  applyTop() {
    const on = this.pinned || (this.clickThrough && !this.cover);
    if (on !== this.win.isAlwaysOnTop()) this.win.setAlwaysOnTop(on, 'floating');
  }

  stepOpacity(d) {
    this.setOpacity(this.baseOpacity + d);
    this.pushOpacity();
  }

  /** Shows the site's version for phones in this tab, or the usual one again. Many sites choose by the page's width, not by
   *  what the browser says it is, so a wide window becomes as wide as a phone and gets its width back afterwards. */
  toggleMobile() {
    const url = this.wc.getURL();
    setMobile(this.tab, !this.tab.mobile);
    this.fitPhone(this.tab.mobile);
    if (webURL(url)) { const plain = lib.withoutDesktopMark(url); if (plain === url) this.wc.reload(); else this.wc.loadURL(plain); }
    this.pushState();
  }

  fitPhone(on) {
    if (this.win.isFullScreen() || this.win.isMaximized()) return;
    const b = this.win.getBounds(), a = screen.getDisplayMatching(b).workArea;
    let width;
    if (on) {
      if (b.width <= 600) return;
      this.wideWidth = b.width;
      width = PHONE_WIDTH;
    } else {
      width = this.wideWidth;
      this.wideWidth = 0;
      if (!width || Math.abs(b.width - PHONE_WIDTH) > 2) return;   // resized since: it stays as it is
    }
    // The side nearer to the screen's edge stays where it is.
    const x = b.x + b.width / 2 > a.x + a.width / 2 ? b.x + b.width - width : b.x;
    this.win.setBounds({ ...b, width, x: HEADLESS ? b.x : Math.round(Math.max(a.x, Math.min(x, a.x + a.width - width))) });
    this.saveBounds();
  }

  togglePin() {
    this.pinned = !this.pinned;
    this.applyTop();
    S.onTop = this.pinned;
    dirty('settings');
    this.pushState();
  }

  zoom(d) {
    this.wc.setZoomFactor(d ? Math.min(5, Math.max(0.3, this.wc.getZoomFactor() + d)) : 1);
  }

  toggleFill() {
    this.wc.executeJavaScript('window.__sfwbToggle && window.__sfwbToggle()', true).catch(() => {});
  }

  /** The note about an update on its way (see updates.js); null takes it away. */
  updateNote(text) {
    if (!text || this.cover) {
      if (this.note) { this.win.contentView.removeChildView(this.note); this.note.webContents.close(); this.note = null; }
    } else if (!this.note) {
      this.note = viewFor('sfwb://update', true);
      owner.set(this.note.webContents, this);
      this.win.contentView.addChildView(this.note);
      this.layout();
    } else this.note.webContents.send('sfwb:update', text);
  }

  // MARK: find
  showFind() {
    this.find.setVisible(true);
    this.win.contentView.addChildView(this.find);
    this.find.webContents.focus();
    this.find.webContents.send('sfwb:focusFind');
  }
  findText(text, forward = true, again = false) {
    this.lastFind = text;
    if (!text) { this.wc.stopFindInPage('clearSelection'); this.find.webContents.send('sfwb:found', null); return; }
    this.wc.findInPage(text, { forward, findNext: !again });
  }
  findAgain(forward) {
    if (!this.find.getVisible() || !this.lastFind) this.showFind(); else this.findText(this.lastFind, forward, true);
  }
  closeFind() {
    this.find.setVisible(false);
    this.wc.stopFindInPage('clearSelection');
    this.wc.focus();
  }

  // MARK: hover reveal
  poll() {
    if (this.cover || this.win.isMinimized() || !this.win.isVisible()) return;
    const p = screen.getCursorScreenPoint(), b = this.win.getContentBounds();
    const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    const fromTop = p.y - b.y;
    if (S.hoverOn) this.setPointerOver(inside && !this.clickThrough);
    if (this.clickThrough) {
      // Clicks elsewhere go to other apps, unseen here: the open panel closes once the pointer has been away for a while.
      const t = this.throughIsOpen && this.through && !this.through.isDestroyed() && this.through.getBounds();
      const at = t && p.x >= t.x - 20 && p.x < t.x + t.width + 20 && p.y >= t.y - 20 && p.y < t.y + t.height + 20;
      this.awayTicks = t && !at ? (this.awayTicks || 0) + 1 : 0;
      if (this.awayTicks > 25) { this.awayTicks = 0; this.through.webContents.send('sfwb:throughOpen', false); }
      return;
    }
    if (inside && (fromTop <= REVEAL_ZONE || (this.barShown && fromTop <= this.barHeight))) this.showBar(); else this.scheduleHide();
  }
  showBar() {
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (this.barShown || this.cover || this.clickThrough) return;
    this.barShown = true;
    this.bar.setVisible(true);
    this.win.contentView.addChildView(this.bar);   // to the top
    if (this.find.getVisible()) this.win.contentView.addChildView(this.find);
    this.bar.webContents.send('sfwb:shown');
  }
  scheduleHide() {
    if (!this.barShown || this.hideTimer) return;
    this.hideTimer = setTimeout(() => { this.hideTimer = null; this.hideBar(); }, 600);
  }
  hideBar() {
    if (this.barBusy || this.menuOpen) return;
    const hadFocus = this.bar.webContents.isFocused();
    this.barShown = false;
    this.bar.setVisible(false);
    this.win.contentView.removeChildView(this.bar);   // a hidden view's drag area could still move the window on Windows
    if (hadFocus) this.wc.focus();
  }
  baseHeight() { return BAR_HEIGHT + (barShown() ? BOOKMARKS_HEIGHT : 0); }
  barState({ busy, height }) {
    this.barBusy = !!busy;
    const base = this.baseHeight();
    const h = Math.max(base, Math.min(620, this.win.getContentBounds().height, Number(height) || base));   // room for the open panels
    if (h !== this.barHeight) { this.barHeight = h; this.layout(); }
  }

  // MARK: panic cover
  coverView(url) {
    const v = new WebContentsView({ webPreferences: { sandbox: true } });
    v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    v.webContents.setAudioMuted(true);   // a ready cover loads hidden: no sound until it's shown
    v.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown') panicKey(e, i); });
    // A cover made while the VPN was connecting loads again once it's up (see online()).
    v.webContents.on('did-fail-load', (_e, code, _d, u, main) => { if (main && code !== -3) v.webContents.failedLoad = u; });
    v.webContents.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) v.webContents.failedLoad = null; });
    v.webContents.loadURL(url);
    this.win.contentView.addChildView(v);
    const { width, height } = this.win.getContentBounds();
    v.setBounds({ x: 0, y: 0, width, height });
    return v;
  }
  /** "Keep ready": the cover page waits, loaded and hidden, above everything else in the window. */
  prepareCover() {
    const want = S.panicAction === 'cover' && (S.keepReady ?? true) && ['site', 'file'].includes(S.coverKind);
    const url = coverTarget();
    if (want && this.readyCover && this.readyTarget === url) return;
    if (this.readyCover && this.readyCover !== this.cover) { this.win.contentView.removeChildView(this.readyCover); this.readyCover.webContents.close(); }
    this.readyCover = this.readyTarget = null;
    if (!want) return;
    this.readyCover = this.coverView(url);
    this.readyCover.setVisible(false);
    this.readyTarget = url;
  }
  /** Covers the window with an unrelated page, fully opaque, leaving the tabs untouched underneath. */
  showCover(url) {
    if (this.cover) return;
    this.updateNote(null);
    const v = this.readyCover && this.readyTarget === url ? this.readyCover : this.coverView(url);
    v.setVisible(true);
    this.win.contentView.addChildView(v);
    this.cover = v;
    this.hideSubs();
    this.applyOpacity();
    this.applyThrough();
    this.barShown = false;
    this.bar.setVisible(false);
    this.win.contentView.removeChildView(this.bar);
    this.find.setVisible(false);
    v.webContents.setAudioMuted(false);
    v.webContents.focus();
  }
  hideCover() {
    const v = this.cover;
    if (!v) return;
    if (v === this.readyCover) v.setVisible(false);
    else { this.win.contentView.removeChildView(v); v.webContents.close(); }
    this.cover = null;
    this.applyOpacity();
    this.applyThrough();
    this.wc.focus();
  }

  // MARK: opaque subtitles. The window's opacity fades everything in it, so the subtitles a page draws as text
  // (found by subs.js) are copied into a click-through child window that isn't faded, placed exactly over them.
  /** Whether the current tab should look for subtitles: setting on, window faded, nothing covering it. */
  subsWanted() { return !!S.opaqueSubs && this.wantedOpacity < 0.999 && !this.cover && !panicked; }
  /** Whether the copy shows now: also while the window is on screen (it keeps its lines while minimized). */
  subsActive() { return this.subsWanted() && this.win.isVisible() && !this.win.isMinimized(); }
  /** Tells the current tab whether to look for subtitles, and shows or hides the copy. */
  updateSubs() {
    const on = this.subsWanted(), wc = this.tab?.webContents;
    for (const t of new Set([this.subsTab, wc])) {
      if (t && !t.isDestroyed()) t.executeJavaScriptInIsolatedWorld(SCRIPT_WORLD, [{ code: `window.__sfwbSubs && window.__sfwbSubs.enable(${on && t === wc})` }]).catch(() => {});
    }
    if (this.subsTab !== wc || !on) this.subsLines = [];
    this.subsTab = wc;
    this.layoutSubs();
  }
  /** subs.js in the current tab reports its subtitles (CSS px of the visual viewport, and that viewport's scale). */
  showSubs(msg) {
    const num = x => typeof x === 'number' && Number.isFinite(x);
    const rect = r => Array.isArray(r) && r.length === 4 && r.every(num);
    const color = c => Array.isArray(c) && c.length === 4 && c.every(num);
    this.subsLines = msg.subs.slice(0, 60).filter(l => l && typeof l.text === 'string' && l.text && rect([l.x, l.y, l.w, l.h])
      && num(l.font?.size) && l.font.size > 0 && color(l.color) && Array.isArray(l.shadows) && l.shadows.every(x => Array.isArray(x) && x.length === 7 && x.every(num))
      && (!l.bg || color(l.bg)) && (!l.bgRect || rect(l.bgRect)) && (!l.clip || rect(l.clip)))
      .map(l => ({ text: l.text.slice(0, 500), x: l.x, y: l.y, w: l.w, h: l.h, color: l.color, shadows: l.shadows.slice(0, 8),
        font: { size: Math.min(l.font.size, 400), weight: Number(l.font.weight) || 400, italic: !!l.font.italic, family: String(l.font.family || '').slice(0, 300) },
        bg: l.bg || null, bgRect: l.bg && l.bgRect || null, radius: num(l.radius) ? Math.min(Math.max(l.radius, 0), 100) : 0, clip: l.clip || null }));
    this.subsScale = num(msg.scale) && msg.scale > 0 && msg.scale < 20 ? msg.scale : 1;
    this.layoutSubs();
  }
  hideSubs() { if (this.subs && !this.subs.isDestroyed() && this.subs.isVisible()) this.subs.hide(); }
  layoutSubs() {
    if (!this.subsLines?.length || !this.subsActive()) { this.hideSubs(); return; }
    const k = this.wc.getZoomFactor() * this.subsScale, b = this.win.getContentBounds();
    // The copy's window covers the lines and their backgrounds, with room for shadows, within the page.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const l of this.subsLines) {
      let r = [l.x, l.y, l.x + l.w, l.y + l.h];
      if (l.bgRect) r = [Math.min(r[0], l.bgRect[0]), Math.min(r[1], l.bgRect[1]), Math.max(r[2], l.bgRect[0] + l.bgRect[2]), Math.max(r[3], l.bgRect[1] + l.bgRect[3])];
      if (l.clip) r = [Math.max(r[0], l.clip[0]), Math.max(r[1], l.clip[1]), Math.min(r[2], l.clip[0] + l.clip[2]), Math.min(r[3], l.clip[1] + l.clip[3])];
      const room = Math.max(0, ...l.shadows.map(s => Math.abs(s[0]) + Math.abs(s[1]) + s[2] * 2)) + 4;
      if (r[2] > r[0] && r[3] > r[1]) { x0 = Math.min(x0, r[0] - room); y0 = Math.min(y0, r[1] - room); x1 = Math.max(x1, r[2] + room); y1 = Math.max(y1, r[3] + room); }
    }
    const X0 = Math.floor(b.x + Math.max(0, x0 * k)), Y0 = Math.floor(b.y + Math.max(0, y0 * k));
    const X1 = Math.ceil(b.x + Math.min(b.width, x1 * k)), Y1 = Math.ceil(b.y + Math.min(b.height, y1 * k));
    if (!(X1 > X0 && Y1 > Y0)) { this.hideSubs(); return; }
    if (!this.subs || this.subs.isDestroyed()) {
      this.subs = new BrowserWindow({ ...OFFSCREEN, parent: this.win, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
        focusable: false, skipTaskbar: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, webPreferences: { sandbox: true } });
      this.subs.setIgnoreMouseEvents(true);
      this.subsReady = this.subs.webContents.loadURL('sfwb://subs').catch(() => {});
    }
    const win = this.subs, frame = { lines: this.subsLines, k, dx: b.x - X0, dy: b.y - Y0 };
    win.setBounds({ x: X0, y: Y0, width: X1 - X0, height: Y1 - Y0 });
    win.setAlwaysOnTop(this.win.isAlwaysOnTop(), 'floating');
    this.subsReady.then(() => win.isDestroyed() ? null : win.webContents.executeJavaScript(`render(${JSON.stringify(frame)})`)).then(() => {
      if (!win.isDestroyed() && win === this.subs && this.subsActive() && this.subsLines.length && !win.isVisible()) win.showInactive();
    }).catch(() => {});
  }

  // MARK: keys (Chrome's Windows shortcut set). Run for every view, so they work while a page has focus.
  key(e, i) {
    if (i.type !== 'keyDown' || panicKey(e, i)) return;
    const ctrl = i.control || (isMac && i.meta), k = i.key.length === 1 ? i.key.toLowerCase() : i.key, sh = i.shift;
    let f = null;
    if (ctrl && i.alt && !sh) {
      // As on macOS (Option-Command there): opacity up and down, keep on top.
      f = { ArrowUp: () => this.stepOpacity(0.1), ArrowDown: () => this.stepOpacity(-0.1), t: () => this.togglePin() }[k];
    } else if (ctrl && !i.alt) {
      f = {
        t: () => sh ? this.reopenTab() : this.newTab(),
        n: () => sh ? this.newPrivateTab() : new Win([]),
        w: () => sh ? this.win.close() : this.closeTab(this.current),
        l: () => this.focusAddress(),
        m: sh && (() => this.toggleMobile()),
        r: () => sh ? this.wc.reloadIgnoringCache() : this.wc.reload(),
        f: () => sh ? this.toggleFill() : this.showFind(),
        g: () => this.findAgain(!sh),
        h: () => this.showPage('history'),
        j: () => this.showPage('downloads'),
        d: () => this.starPanel(),
        o: () => sh && this.showPage('bookmarks'),
        b: sh && (() => { toggleBookmarksBar(); this.showBar(); }),
        Tab: () => this.nextTab(sh ? -1 : 1),
        PageDown: () => this.nextTab(1),
        PageUp: () => this.nextTab(-1),
        '=': () => this.zoom(0.1), '+': () => this.zoom(0.1), '-': () => this.zoom(-0.1), _: () => this.zoom(-0.1), 0: () => this.zoom(0),
        ',': () => openSettings(false),
        F5: () => this.wc.reloadIgnoringCache(),
      }[k];
      if (!f && /^[1-9]$/.test(k) && !sh) f = () => this.select(k === '9' ? this.tabs.length - 1 : Number(k) - 1);
    } else if (i.alt && !ctrl && !sh) {
      f = { ArrowLeft: () => this.wc.navigationHistory.goBack(), ArrowRight: () => this.wc.navigationHistory.goForward() }[k];
    } else if (!ctrl && !i.alt) {
      f = {
        F5: () => sh ? this.wc.reloadIgnoringCache() : this.wc.reload(),
        F3: () => this.findAgain(!sh),
        F6: () => !sh && this.focusAddress(),
        F11: () => !sh && this.win.setFullScreen(!this.win.isFullScreen()),
      }[k];
    }
    if (f) { e.preventDefault(); f(); }
  }

  closed() {
    for (const s of [this.subs, this.through]) if (s && !s.isDestroyed()) s.destroy();
    clearInterval(this.timer);
    clearInterval(this.fade);
    clearTimeout(this.hideTimer);
    for (const v of [...this.tabs, this.bar, this.find, this.readyCover, this.cover]) if (v?.webContents && !v.webContents.isDestroyed()) v.webContents.close();
    wins.delete(this);
    plugins.official('video-plus')?.floatChanged();   // with no window left they go, and the app can end
    privateTabClosed();
    if (lastWin === this) lastWin = [...wins].pop() || null;
  }
}

/** The page the panic cover shows, falling back to Google when the chosen site or file isn't set. */
function coverTarget() {
  if (S.coverKind === 'site' && /^https?:\/\/\S+/i.test(S.coverSite || '')) return S.coverSite;
  if (S.coverKind === 'file' && S.coverFile && fs.existsSync(S.coverFile)) return pathToFileURL(S.coverFile).href;
  return HOME;
}

function adChanged() {
  for (const w of wins) w.pushState();
  for (const wc of allWebContents.getAllWebContents()) if (wc.getURL().startsWith('sfwb://settings')) wc.send('sfwb:settings');
}

// MARK: panic

function pauseMedia(wc) {
  for (const f of wc.mainFrame.framesInSubtree) {
    f.executeJavaScript("document.querySelectorAll('video, audio').forEach(m => m.pause()); if (navigator.mediaSession) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; }").catch(() => {});
  }
}

/** Panic: what it does is chosen in Settings. Pressing it again undoes the first two actions. */
function togglePanic() {
  if (panicked) {
    panicked = false;
    plugins.official('video-plus')?.floatChanged();
    hiding.apply(S, wins, false);
    for (const w of wins) {
      clearTimeout(w.minimizeTimer);
      for (const t of w.tabs) t.webContents?.setAudioMuted(false);
      w.hideCover();
      if (w.win.isMinimized()) w.win.restore();
      w.updateSubs();
      w.applyThrough();
    }
    for (const p of hiddenByPanic.splice(0)) if (!p.isDestroyed()) p.show();
    lastWin?.win.focus();
    return;
  }
  for (const w of wins) { w.hideSubs(); w.hideThrough(); w.bar.webContents.send('sfwb:pageClick'); }   // first, before anything else moves; closes the popovers and plugin popups
  if (S.panicClosesPrivate) for (const w of wins) w.closePrivateTabs();
  const action = S.panicAction || 'minimize';
  if (action === 'quit') { try { plugins.stopAll(); vpn.stop(); for (const w of wins) w.saveSession(true); flush(); } finally { app.exit(0); } return; }   // at once: no prompts
  panicked = true;
  plugins.official('video-plus')?.floatChanged();
  hiding.apply(S, wins, true);
  for (const w of wins) {
    for (const t of w.tabs) if (t.webContents) { pauseMedia(t.webContents); t.webContents.setAudioMuted(true); }
    if (action === 'cover') w.showCover(coverTarget());
    else {
      // Blank the window first: Windows keeps the last picture for Alt+Tab and the taskbar preview.
      w.showCover(BLANK);
      w.minimizeTimer = setTimeout(() => w.win.minimize(), 60);
    }
  }
  for (const p of BrowserWindow.getAllWindows()) if (p.isVisible() && ![...wins].some(w => w.win === p)) { p.hide(); hiddenByPanic.push(p); }   // Settings, Import
}

/** A press of the panic shortcut. Presses within 300 ms of the last are a key bounce or a double press: ignored. */
let lastPanicPress = 0;
function panicPressed() {
  const now = Date.now();
  if (now - lastPanicPress < 300) return;
  lastPanicPress = now;
  togglePanic();
}

/** Whether the system took the panic shortcut; Settings says so when it didn't. */
let panicRegistered = false;
/** When it didn't, the shortcut still works while the browser is in front. Returns whether the key was it. */
function panicKey(e, i) {
  if (panicRegistered || !S.panicShortcut || !lib.inputMatches(S.panicShortcut, i)) return false;
  e.preventDefault();
  panicPressed();
  return true;
}
function registerPanic() {
  globalShortcut.unregisterAll();
  try { panicRegistered = !!S.panicShortcut && globalShortcut.register(S.panicShortcut, panicPressed); } catch { panicRegistered = false; }
  for (const wc of allWebContents.getAllWebContents()) if (wc.getURL().startsWith('sfwb://settings')) wc.send('sfwb:settings');
  return panicRegistered;
}

/** Why a shortcut can't be used, or null when it's free. Call with the browser's own hotkey unregistered. */
function panicConflict(accel) {
  if (!lib.panicKeyOK(accel)) return 'not allowed: use Ctrl or Alt with it, or an F-key';
  if (lib.APP_SHORTCUTS.includes(accel)) return 'used by SFW Browser';
  try {
    if (!globalShortcut.register(accel, () => {})) return 'used by another app';
    globalShortcut.unregister(accel);
    return null;
  } catch { return 'not a valid shortcut'; }
}

// MARK: settings, import and the other windows with the browser's own pages

const pageWindows = {};
function openPageWindow(name, url, opts) {
  if (pageWindows[name] && !pageWindows[name].isDestroyed()) { pageWindows[name].focus(); return pageWindows[name]; }
  const w = new BrowserWindow({ width: 600, height: 640, title: 'SFW Browser', autoHideMenuBar: true, ...opts, ...OFFSCREEN,
    show: !HEADLESS, webPreferences: { preload: PRELOAD, sandbox: true } });
  w.setMenu(null);
  w.loadURL(url);
  w.show();
  pageWindows[name] = w;
  return w;
}
function openSettings(first) {
  const w = openPageWindow('settings', `sfwb://settings${first ? '?first=1' : ''}`, { height: first ? 460 : 820 });
  if (first) w.on('closed', () => { S.panicSetUp = true; dirty('settings'); registerPanic(); });
  return w;
}
// Report a Problem: the address of the page in front when it was opened can go with it.
let reportPage = null, quitting = false;
function openReport(w) {
  const url = w?.tab?.secret ? '' : w?.wc.getURL();
  reportPage = webURL(url) ? url : null;
  const open = pageWindows.report && !pageWindows.report.isDestroyed();
  const win = openPageWindow('report', 'sfwb://report', { width: 500, height: 526, useContentSize: true, resizable: false });
  if (open) win.webContents.send('sfwb:report');
  return win;
}
const osName = () => lib.osLabel(process.platform, process.getSystemVersion(), process.arch);
/** Sent from the main process (through the session's proxy, so the VPN when it's on), with a 15 s limit. */
async function sendReport({ message, email, includePage } = {}) {
  const text = String(message || '').trim(), mail = String(email || '').trim();
  if ([...text].length < 10 || !lib.emailOK(mail)) return { ok: false, why: lib.reportError(400, 'invalid') };
  const body = lib.reportBody({ message: text, email: mail, version: app.getVersion(), os: osName(), page: includePage ? reportPage : null });
  try {
    const r = await net.fetch(REPORT_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    return r.status === 200 && j?.ok === true ? { ok: true } : { ok: false, why: lib.reportError(r.status, j?.error) };
  } catch (e) {
    return { ok: false, why: lib.reportError(0, null, e?.name === 'TimeoutError') };
  }
}

function openImport(first) {
  return openPageWindow('import', `sfwb://import${first ? '?first=1' : ''}`, { width: 520, height: 560 });
}

async function importCSV(parent) {
  try { await importCSVFile(parent); } catch (e) { dialog.showErrorBox("Couldn't import the passwords", e.message); }
}
async function importCSVFile(parent) {
  const r = await dialog.showOpenDialog(parent, { message: 'Choose a passwords file exported from Chrome, Firefox, Edge or a password manager',
    filters: [{ name: 'CSV files', extensions: ['csv'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return;
  const logins = lib.parsePasswordCSV(fs.readFileSync(r.filePaths[0], 'utf8'));
  const saved = logins.length ? passwords.save(logins) : 0;
  await dialog.showMessageBox(parent, logins.length
    ? { message: `Imported ${saved} passwords`, detail: `They're stored encrypted on this computer. You can now delete ${path.basename(r.filePaths[0])}: it holds your passwords unencrypted.` }
    : { message: 'No passwords found in that file', detail: 'It needs url, username and password columns.' });
}

async function exportCSV(parent) {
  try { await exportCSVFile(parent); } catch (e) { dialog.showErrorBox("Couldn't export the passwords", e.message); }
}
async function exportCSVFile(parent) {
  const list = passwords.list();
  if (!list.length) { await dialog.showMessageBox(parent, { message: 'No saved passwords to export' }); return; }
  const ok = await dialog.showMessageBox(parent, { type: 'warning', buttons: ['Export…', 'Cancel'], defaultId: 0, cancelId: 1,
    message: `Export ${list.length} passwords?`, detail: 'The file will hold your passwords unencrypted. Anyone who can open it can read them. Keep it safe and delete it when you\'re done.' });
  if (ok.response !== 0) return;
  const r = await dialog.showSaveDialog(parent, { defaultPath: path.join(app.getPath('downloads'), 'SFW Browser Passwords.csv'),   // Documents is often synced to OneDrive
    filters: [{ name: 'CSV files', extensions: ['csv'] }] });
  if (r.canceled || !r.filePath) return;
  const logins = list.map(x => ({ url: `${x.scheme || 'https'}://${x.host}/`, username: x.username, password: x.password }))
    .sort((a, b) => (a.url + a.username).localeCompare(b.url + b.username));
  fs.writeFileSync(r.filePath, lib.writePasswordCSV(logins), { mode: 0o600 });
}

let sources = [];
async function runImport(sender, index, kinds) {
  const src = sources[index];
  if (!src) throw new Error('no such browser');
  const progress = (text, f) => { if (!sender.isDestroyed()) sender.send('sfwb:progress', text, f); };
  // Reading is the first half, saving into the browser the second.
  const data = await importer.read(src, kinds, { progress: (t, f) => progress(t, f * 0.5) });
  const done = [], saveFailed = [];
  // Each kind on its own: one that can't be saved (passwords on Linux without a keyring) doesn't stop the rest.
  const save = (kind, f) => { if (kinds.includes(kind)) return Promise.resolve().then(f).catch(e => { saveFailed.push(`Couldn't save the ${kind}: ${e.message}`); }); };
  await save('bookmarks', () => {
    const have = new Set(lib.bmLinks(store.bookmarks).map(b => b.url));
    let n = 0;
    for (const b of data.bookmarks) {
      if (have.has(b.url) || !/^https?:/i.test(b.url)) continue;   // no javascript: bookmarklets
      have.add(b.url);
      lib.bmAdd(store.bookmarks, lib.bmFolderPath(store.bookmarks, b.folder ? `${src.browser}/${b.folder}` : src.browser).id, { title: b.title, url: b.url });
      n++;
    }
    bookmarksChanged();
    done.push(`${n} bookmarks`);
  });
  await save('history', () => {
    const have = new Set(store.history.map(h => h.url));
    store.history.push(...data.history.filter(h => /^https?:/.test(h.url) && !have.has(h.url)));
    store.history.sort((a, b) => a.date - b.date);
    if (store.history.length > 5000) store.history.splice(0, store.history.length - 5000);
    dirty('history');
    done.push(`${data.history.length} history entries`);
  });
  if (data.logins.length) await save('passwords', () => {
    progress('Saving passwords…', 0.55);
    done.push(`${passwords.save(data.logins)} passwords`);
  });
  await save('cookies', async () => {
    let set = 0;
    for (const [i, c] of data.cookies.entries()) {
      try { await session.defaultSession.cookies.set(c); set++; } catch {}
      if (i % 25 === 0) progress(`Adding cookies… ${i + 1} of ${data.cookies.length}`, 0.6 + 0.4 * i / data.cookies.length);
    }
    done.push(`${set} cookies`);
  });
  progress('Done', 1);
  const notes = [];
  if (data.appBound) {
    notes.push(`${data.appBound} sign-ins are locked by ${src.browser}'s app-bound encryption and can't be read by other apps. Sign in again on those sites.`);
  }
  if (data.unreadable) notes.push(`${data.unreadable} values couldn't be decrypted.`);
  notes.push(...saveFailed);
  if (kinds.includes('cookies')) notes.push('Reload open pages to use the imported sign-ins.');
  return { browser: src.name, done, problems: data.problems, notes };
}

// MARK: the API of the browser's own pages (sfwb://). Only those pages can call it.

const updater = {
  get automatic() { return S.autoUpdate ?? true; },
  get tried() { return S.updateTried; },
  set tried(v) { S.updateTried = v; dirty('settings'); flush(); },
  route: () => lib.helperRoute(vpn.off(), vpn.httpPort(), S.vpn || 'warp'),
  mayRestart: () => !secret && !panicked && !!S.panicSetUp && ![...wins].some(w => w.cover) && !downloads.some(d => d.state === 'Downloading')
    && !plugins.official('video-downloader')?.busy(),
  changed() {
    for (const w of wins) w.updateNote(w === (lastWin || w) ? updates.note() : null);
    for (const wc of allWebContents.getAllWebContents()) if (wc.getURL().startsWith('sfwb://settings')) wc.send('sfwb:settings');
  },
};
const SETTABLE = {
  autoUpdate: () => { if (S.autoUpdate) updates.check(); },
  minOpacity: () => { for (const w of wins) { w.setOpacity(w.baseOpacity); w.pushOpacity(); } },
  pauseOnOutput: () => {},
  disguiseAlways: () => hiding.apply(S, wins, panicked),
  adblock: adChanged,
  dns: () => { applyDNS(); if (vpn.running()) vpn.restart(); },   // the tunnel asks the chosen DNS service too
  vpn: () => vpn.restart(),
  panicAction: prepareCovers, coverKind: prepareCovers, coverSite: prepareCovers, keepReady: prepareCovers,
  panicClosesPrivate: () => {},
  opaqueSubs: () => { for (const w of wins) w.updateSubs(); },
  hideFromCapture: applyCapture,
};
/** Hide from screen sharing and recordings: every window the browser has open, and (see app.whenReady) every new one. */
function applyCapture() {
  for (const w of BaseWindow.getAllWindows()) w.setContentProtection(!!S.hideFromCapture);
  adChanged();   // the toolbars' and Settings' switches
}
function setHideFromCapture(on) { S.hideFromCapture = !!on; dirty('settings'); applyCapture(); }
function disguiseState() {
  const id = S.disguise || '';
  return { id, always: !!S.disguiseAlways, all: [...hiding.BUILT_IN, ...(S.disguiseName ? [['custom', S.disguiseName]] : [])], picture: id && hiding.image(id)?.resize({ width: 44 }).toDataURL() || '' };
}
let checkSound = null;   // see hiding.watchSound
function prepareCovers() { for (const w of wins) w.prepareCover(); }

const api = {
  // toolbar
  state: ({ w }) => w.pushState(),
  go: ({ w }, text) => w.go(String(text)),
  back: ({ w }) => w.wc.navigationHistory.goBack(),
  forward: ({ w }) => w.wc.navigationHistory.goForward(),
  reload: ({ w }) => w.wc.reload(),
  closeWindow: ({ w }) => w.win.close(),
  newTab: ({ w }) => w.newTab(),
  selectTab: ({ w }, i) => w.select(i),
  closeTab: ({ w }, i) => w.closeTab(i),
  toggleFill: ({ w }) => w.toggleFill(),
  toggleShield: ({ w }) => w.toggleShield(),   // the shield panel's "On <site>" switch
  // The opacity panel. While one of its sliders moves, the window shows the opacity it sets, wherever the pointer is.
  setOpacity: ({ w }, v) => { w.previewHover = false; w.setOpacity(Number(v)); },
  setHover: ({ w }, on, v) => {
    if (Number(v) > 0 && Number(v) <= 1) S.hoverOpacity = Number(v);
    S.hoverOn = !!on;
    dirty('settings');
    w.previewHover = S.hoverOn;
    for (const x of wins) { x.applyOpacity(); x.pushOpacity(); }
  },
  setThrough: ({ w }, on) => w.setThrough(!!on),
  opacityState: ({ w }) => w.pushOpacity(),
  opacityClosed: ({ w }) => w.previewDone(),
  throughOpen: ({ w }, on) => w.openThrough(!!on),
  soundCheck: () => { checkSound?.(); },
  mediaButton: ({ e }, op) => plugins.official('video-plus')?.button(e.sender, op) ?? null,
  togglePin: ({ w }) => w.togglePin(),
  toggleMobile: ({ w }) => w.toggleMobile(),
  tabMenu: ({ w }) => w.tabMenu(),
  barState: ({ w }, s) => w.barState(s || {}),
  complete: ({ w }, text) => lib.complete(String(text), candidates()),
  toggleMaximize: ({ w }) => w.win.isMaximized() ? w.win.unmaximize() : w.win.maximize(),   // a double click on the tab bar
  focusPage: ({ w }) => w.wc.focus(),
  moveBy: ({ w }, dx, dy) => { const [x, y] = w.win.getPosition(); w.win.setPosition(x + Math.round(dx), y + Math.round(dy)); },
  // find bar
  find: ({ w }, text, forward, again) => w.findText(String(text), forward !== false, !!again),
  closeFind: ({ w }) => w.closeFind(),
  // history, bookmarks, downloads
  history: () => store.history.slice().reverse(),
  clearHistory: () => { store.history = []; dirty('history'); plugins.official('video-plus')?.forget(); },
  // bookmarks: the bar, the star's panel and the bookmark manager
  bookmarks: () => store.bookmarks,
  bookmarkPage: ({ w }) => w.bookmarkPage(),
  bmAdd: (_, parentId, index, item) => {
    const folder = !item?.url;
    if (!folder && !webURL(item.url)) throw new Error('not a web address');
    const n = lib.bmAdd(store.bookmarks, String(parentId), folder ? { title: item?.title, children: [] } : { title: item.title, url: item.url }, index);
    if (n) bookmarksChanged();
    return n?.id ?? null;
  },
  bmMove: (_, id, parentId, index) => { const ok = lib.bmMove(store.bookmarks, String(id), String(parentId), index); if (ok) bookmarksChanged(); return ok; },
  bmUpdate: (_, id, { title, url } = {}) => {
    const n = lib.bmFind(store.bookmarks, String(id))?.node;
    if (!n || n.id === 'bar') return false;
    if (typeof title === 'string' && title.trim()) n.title = title.trim();
    if (url !== undefined && n.url) { if (!webURL(url)) throw new Error('not a web address'); n.url = url; }
    bookmarksChanged();
    return true;
  },
  bmRemove: (_, id) => { const r = lib.bmRemove(store.bookmarks, String(id)); if (r) { lastRemoved = r; bookmarksChanged(); } return !!r; },
  bmUndo: () => { if (!lastRemoved) return false; lib.bmRestore(store.bookmarks, lastRemoved); lastRemoved = null; bookmarksChanged(); return true; },
  openURL: ({ w }, url, background) => w.openURL(url, !!background),
  openAll: ({ w }, id) => {
    const f = lib.bmFind(store.bookmarks, String(id))?.node;
    for (const b of (f?.children || []).filter(c => webURL(c.url)).reverse()) w.addTab(b.url, false, w.current + 1);
  },
  toggleBookmarksBar: ({ w }) => { toggleBookmarksBar(); w.showBar(); },
  openBookmarkManager: ({ w }) => { w.showPage('bookmarks'); w.win.focus(); },
  downloads: () => downloadList(),
  reveal: (_, key) => {
    const k = String(key), fast = plugins.official('fast-downloads');
    if (k[0] === 'b' && downloads[k.slice(1)]) shell.showItemInFolder(downloads[k.slice(1)].path);
    else if (k[0] === 'f' && fast) fast.calls.reveal({ id: k.slice(1) });
  },
  downloadAction: async (_, key, action) => {
    const k = String(key), fast = plugins.official('fast-downloads');
    if (k[0] === 'f' && fast && ['pause', 'resume', 'cancel'].includes(action)) await fast.calls[action]({ id: k.slice(1) });
  },
  // plugins
  plugins: () => plugins.list(),
  pluginEnable: (_, id, on) => plugins.setEnabled(String(id), !!on),
  pluginSet: (_, id, key, value) => plugins.set(String(id), String(key), value),
  pluginSetup: (_, id, action) => plugins.setup(String(id), String(action)),
  openPlugins: ({ w }) => { w.showPage('plugins'); w.win.focus(); },
  openDownloads: () => shell.openPath(app.getPath('downloads')),
  // settings
  settings: () => ({
    pauseOnOutput: S.pauseOnOutput ?? true, disguise: disguiseState(),
    autoUpdate: updater.automatic, update: updates.status(),
    minOpacity: S.minOpacity ?? 0.5, opaqueSubs: !!S.opaqueSubs, adblock: S.adblock ?? true, adStatus: adblock.status(), adUpdated: S.adblockUpdated || null,
    allowed: S.adblockAllow || [], dns: S.dns || 'adguard', dnsChoices: lib.DNS_CHOICES,
    vpn: S.vpn || 'warp', vpnChoices: vpn.MODES, vpnStatus: vpn.status(), vpnDown: vpn.down(),
    panicShortcut: S.panicShortcut || '', panicOK: panicRegistered || !S.panicShortcut,
    panicAction: S.panicAction || 'minimize', coverKind: S.coverKind || 'google', coverSite: S.coverSite || '', coverFile: S.coverFile || '',
    keepReady: S.keepReady ?? true, panicClosesPrivate: !!S.panicClosesPrivate, platform: process.platform, hideFromCapture: !!S.hideFromCapture,
  }),
  set: (_, key, value) => {
    if (!(key in SETTABLE)) throw new Error('unknown setting');
    S[key] = value;
    dirty('settings');
    SETTABLE[key]();
  },
  updateNow: () => { if (updates.status().ready) updates.restart(); else updates.check(); },
  updateDecline: () => updates.decline(),
  updateNote: () => updates.note(),
  openSettings: () => { openSettings(false); },
  updateLists: () => { adblock.update(); },
  vpnRetry: () => { vpn.restart(); },
  clearAllowed: () => { S.adblockAllow = []; dirty('settings'); adChanged(); },
  panicChoices: () => {
    globalShortcut.unregisterAll();   // so the check doesn't count the browser's own hotkey as taken
    const free = lib.PANIC_CANDIDATES.filter(a => !panicConflict(a));
    const choices = free.length ? [...free] : [lib.PANIC_CANDIDATES[0]];
    if (S.panicShortcut && !choices.includes(S.panicShortcut)) choices.unshift(S.panicShortcut);
    if (!S.panicShortcut) { S.panicShortcut = choices[0]; dirty('settings'); }
    registerPanic();
    return { choices, current: S.panicShortcut, free: free.length, total: lib.PANIC_CANDIDATES.length };
  },
  setPanicShortcut: (_, accel) => {
    globalShortcut.unregisterAll();
    const why = accel === S.panicShortcut ? null : panicConflict(String(accel));
    if (!why) { S.panicShortcut = accel; dirty('settings'); }
    registerPanic();
    return why;
  },
  pickCoverFile: async ({ e }) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      message: 'Choose the page to show when you press the panic shortcut', filters: [{ name: 'Web pages', extensions: ['html', 'htm'] }], properties: ['openFile'] });
    if (!r.canceled && r.filePaths[0]) { S.coverFile = r.filePaths[0]; dirty('settings'); prepareCovers(); }
    return S.coverFile || '';
  },
  setDisguise: async ({ e }, id) => {
    if (id === 'choose') {
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
        message: 'Choose the picture to show in the taskbar. Its file name becomes the window title.', filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return disguiseState();
      if (hiding.setCustom(r.filePaths[0], S)) S.disguise = 'custom'; else shell.beep();
    } else if (!id || hiding.image(id)) S.disguise = id || '';
    dirty('settings');
    hiding.apply(S, wins, panicked);
    return disguiseState();
  },
  closeWindowOf: ({ e }) => BrowserWindow.fromWebContents(e.sender)?.close(),
  // Report a Problem
  openReport: ({ w }) => { openReport(w); },
  reportInfo: () => ({ version: app.getVersion(), os: osName(), page: reportPage }),
  sendReport: (_, r) => sendReport(r),
  reportOnGitHub: (_, message) => shell.openExternal(lib.githubIssueURL(String(message || '').trim(), app.getVersion(), osName())),
  // import and export
  openImport: () => { openImport(false); },
  importCSV: ({ e }) => importCSV(BrowserWindow.fromWebContents(e.sender) || lastWin?.win),
  exportCSV: ({ e }) => exportCSV(BrowserWindow.fromWebContents(e.sender) || lastWin?.win),
  sources: () => {
    sources = importer.discover();
    const def = importer.defaultBrowser();
    return {
      sources: sources.map(s => ({ name: s.name, unsupported: Object.fromEntries(importer.KINDS.map(k => [k, importer.unsupported(s, k)])) })),
      selected: Math.max(0, sources.findIndex(s => s.browser === def)),
    };
  },
  runImport: ({ e }, i, kinds) => runImport(e.sender, Number(i), Array.isArray(kinds) ? kinds : []),
};

ipcMain.handle('sfwb', (e, cmd, ...args) => {
  if (!(e.senderFrame?.url || '').startsWith('sfwb://') || !Object.hasOwn(api, cmd)) throw new Error('refused');
  // w: the browser window the call is about (for the toolbar, its own; for other pages, the last one used).
  return api[cmd]({ e, w: owner.get(e.sender) || lastWin }, ...args);
});

// The scripts a website frame gets, at document start (see preload.js).
ipcMain.on('sfwb:scripts', e => {
  const f = e.senderFrame, url = f?.url || '';
  const web = /^https?:/.test(f?.origin || '') && owner.has(e.sender);
  e.returnValue = { fill: SCRIPTS.fill, login: web ? SCRIPTS.login : null,
    adskip: web && !f.parent && adblock.activeFor(url) ? SCRIPTS.adskip : null, subs: web ? SCRIPTS.subs : null,
    video: web ? plugins.official('video-downloader')?.script() ?? null : null,
    plus: web ? plugins.official('video-plus')?.script() ?? null : null };
});

// Video+ player (plugins/video-plus/page.js), in a tab's frame.
ipcMain.handle('sfwb:plus', (e, msg) => {
  if (!owner.has(e.sender)) throw new Error('refused');
  return plugins.official('video-plus')?.page(e.senderFrame, e.sender, msg) ?? { off: true };
});

// Video Downloader's button (plugins/video-downloader/page.js), in a tab's frame. The plugin answers for the frame's real
// address; turned off, it tells the button to go.
ipcMain.handle('sfwb:video', (e, msg) => {
  if (!owner.has(e.sender)) throw new Error('refused');
  return plugins.official('video-downloader')?.page(e.senderFrame, e.sender, msg) ?? { off: true };
});

// subs.js: the top frame of the current tab asks whether to look for subtitles, and reports what it finds.
ipcMain.handle('sfwb:subs', (e, msg) => {
  const w = owner.get(e.sender);
  if (!w || e.senderFrame?.parent || e.sender !== w.wc) return null;
  if (msg?.ask) return w.subsWanted();
  if (Array.isArray(msg?.subs)) w.showSubs(msg);
  return null;
});

// Login autofill: answers only for the frame's real origin, never for a host the page names.
ipcMain.handle('sfwb:login', (e, msg) => {
  const origin = e.senderFrame?.origin || '';
  if (!/^https?:\/\//.test(origin) || !owner.has(e.sender)) throw new Error('refused');
  const host = lib.passwordHost(origin), scheme = lib.passwordScheme(origin);
  if (msg?.accounts) return passwords.accounts(host, scheme);
  if (typeof msg?.fill === 'string') return passwords.password(host, scheme, msg.fill);
  throw new Error('unknown request');
});

/** Once the network is there (the VPN connected, or off), pages and ready panic covers that failed while it wasn't load again. */
function reloadFailed() {
  for (const w of wins) {
    for (const v of [...w.tabs, w.readyCover]) {
      const wc = v?.webContents;
      // A moment later, and only if nothing else has started to load by then: right after a failure, with another load
      // close by, this crashed Electron 45 (a use after free; test/private.e2e.js, about one run in five).
      if (wc && !wc.isDestroyed() && wc.failedLoad) setTimeout(() => {
        if (!wc.isDestroyed() && wc.failedLoad && !wc.isLoading()) wc.loadURL(wc.failedLoad).catch(() => {});
      }, 300);
    }
  }
}

function applyDNS() {
  const c = lib.DNS_CHOICES.find(d => d.id === (S.dns || 'adguard')) || lib.DNS_CHOICES[1];
  app.configureHostResolver(c.url ? { secureDnsMode: 'secure', secureDnsServers: [c.url] } : { secureDnsMode: 'off' });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
function servePage(req) {
  const u = new URL(req.url);
  if (u.host === 'offline') return plugins.official('video-downloader')?.serve(req) ?? new Response('Not found', { status: 404 });
  const name = u.pathname.length > 1 ? path.basename(u.pathname) : (u.host === 'history' ? 'list' : u.host) + '.html';
  const f = name === 'icons.js' ? plugins.file('video-plus', name) : path.join(__dirname, 'pages', name);
  if (!fs.existsSync(f)) return new Response('Not found', { status: 404 });
  return new Response(fs.readFileSync(f), { headers: {
    'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
    'content-security-policy': "frame-ancestors 'none'",   // no website can frame the browser's own pages
  } });
}

const argURLs = argv => argv.slice(1).filter(a => /^(https?|file):/i.test(a));

// MARK: app

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    const urls = argURLs(argv);
    if (urls.length && lastWin) { urls.forEach(u => lastWin.addTab(u)); lastWin.win.focus(); } else new Win(urls);
  });
  app.whenReady().then(async () => {
    const oldBookmarks = load('bookmarks.json', []);
    // Version 1 (a flat list) is kept beside the new tree, in case anyone wants it back.
    if (Array.isArray(oldBookmarks) && oldBookmarks.length && !fs.existsSync(file('bookmarks-v1.json'))) fs.copyFileSync(file('bookmarks.json'), file('bookmarks-v1.json'));
    store = { settings: load('settings.json', {}), history: load('history.json', []), bookmarks: lib.bmMigrate(oldBookmarks) };
    S = store.settings;
    // A version downloaded earlier goes in first; not when a link opened the browser, which would get lost.
    if (!argURLs(process.argv).length && updates.installAtLaunch(updater)) return app.exit(0);
    // On Windows and Linux no menu, so no stray accelerators; on macOS (for development) the standard Edit menu for copy and paste.
    Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { label: 'View', submenu: [
      { label: 'Show or Hide Bookmarks Bar', accelerator: 'Ctrl+Shift+B', registerAccelerator: false, click: () => { toggleBookmarksBar(); lastWin?.showBar(); } },
      { label: 'Bookmark Manager', accelerator: 'Ctrl+Shift+O', registerAccelerator: false, click: () => lastWin?.showPage('bookmarks') },
    ] }]) : null);
    if (process.platform === 'win32') app.setAppUserModelId(hiding.APP_ID);   // the installer's shortcuts have it too
    protocol.handle('sfwb', servePage);
    protocol.handle('sfwb-plugin', req => plugins.serve(req));
    app.on('browser-window-created', (_e, b) => b.setContentProtection(!!S.hideFromCapture));   // Settings, Import, subtitles
    applyDNS();
    guardPermissions(session.defaultSession);
    session.defaultSession.on('will-download', onDownload);
    // Until the VPN (when on) has connected or given up, pages wait on a proxy that answers nothing, so nothing goes out
    // without it; then the tabs load again.
    await vpn.hold(session.defaultSession, {
      mode: () => S.vpn || 'warp',
      dns: () => (lib.DNS_CHOICES.find(d => d.id === (S.dns || 'adguard'))?.addresses || ['1.1.1.1'])[0] || '1.1.1.1',
      changed: () => { adChanged(); if (vpn.running() || vpn.status() === 'Off') { reloadFailed(); adblock.retryNow(); } plugins.routeChanged(); updates.routeChanged(); },
    });
    plugins.init({
      helper: name => vpn.helper(name), write: writeFileSafe, uniquePath, downloadsChanged,
      route: () => lib.helperRoute(vpn.off(), vpn.httpPort(), S.vpn || 'warp'),
      isToolbar: wc => [...wins].some(w => w.bar.webContents === wc),
      closePopup: wc => wc.send('sfwb:closePlugin'),
      dataFile: file,
      forVideoPlus: {
        frontTab: () => lastWin?.tab?.webContents,
        tabInfo: wc => { const w = owner.get(wc), t = w?.tabs.find(x => x.webContents === wc); return t ? { title: w.tabTitle(t), secret: !!t.secret } : null; },
        mayFloat: () => !panicked && wins.size > 0,
        shift: HEADLESS ? 10000 : 0,
        // Above every window, on every desktop. It never takes the focus, so what the person works in keeps it.
        buttonWindow: size => {
          const b = new BrowserWindow({ ...OFFSCREEN, width: size, height: size, show: false, frame: false, transparent: true, backgroundColor: '#00000000', focusable: false,
            skipTaskbar: true, hasShadow: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, title: 'Media button',
            webPreferences: { preload: PRELOAD, sandbox: true } });
          b.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
          return b;
        },
      },
      openTab: url => { const w = lastWin || [...wins][0]; if (w) w.addTab(url, true, w.current + 1); },
      pluginsChanged: () => { for (const w of wins) w.pushState(); downloadsChanged(); },
    });
    const online = vpn.restart();
    adblock.start(session.defaultSession, {
      get enabled() { return S.adblock ?? true; },
      get allowed() { return S.adblockAllow || []; },
      get lastUpdate() { return S.adblockUpdated; },
      set lastUpdate(v) { S.adblockUpdated = v; dirty('settings'); },
    }, adChanged, online);
    const urls = argURLs(process.argv);
    if (urls.length) new Win(urls); else if (S.lastTabs?.length) new Win(S.lastTabs, S.lastSelected || 0, Array.isArray(S.lastTitles) ? S.lastTitles : [], Array.isArray(S.lastMobile) ? S.lastMobile : []); else new Win([HOME]);
    updates.start(updater);
    checkSound = hiding.watchSound({
      enabled: () => S.pauseOnOutput ?? true,
      audible: () => [...wins].some(w => w.tabs.some(t => t.webContents?.isCurrentlyAudible())),
      ask: () => process.platform === 'linux' ? hiding.linuxOutput() : [...wins][0].bar.webContents.executeJavaScript('soundOutput()'),
      changed: () => { for (const w of wins) for (const t of w.tabs) if (t.webContents) pauseMedia(t.webContents); },
    });
    // Waking from sleep: the tunnel is checked at once, and lists that couldn't be downloaded are tried again.
    powerMonitor.on('resume', () => { vpn.wake(); adblock.retryNow(); });
    if (!S.importOffered) {
      S.importOffered = true;
      dirty('settings');
      openImport(true).on('closed', () => { if (!S.panicSetUp && !quitting) openSettings(true); });   // not when it closed because the app is quitting
    } else if (!S.panicSetUp) openSettings(true);
    else registerPanic();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    plugins.stopAll();
    vpn.stop();
    for (const w of wins) w.saveSession(true);
    globalShortcut.unregisterAll();
    flush();
  });
}

// For the end-to-end test, which can't press a global shortcut.
module.exports = { togglePanic, bars: () => [...wins].map(w => w.bar), wins: () => [...wins], panicked: () => panicked, plugins };
