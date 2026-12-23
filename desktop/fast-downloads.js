// Fast Downloads, the host side of the official plugin (../plugins/fast-downloads): the browser's downloads go to the
// bundled aria2c over JSON-RPC on 127.0.0.1 (a random port and secret), split into parts and resumable. aria2 runs only
// while its route is known: through the VPN's HTTP proxy when the VPN is up, direct when it is off; while the VPN is on
// but down it isn't running at all, so nothing goes around the VPN. Unfinished downloads survive a restart (aria2's
// session file, and fast-downloads.json for the host's own list).
const { app, shell } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const lib = require('./lib');

// Linux: the static aria2 build looks in /etc/ssl; distributions keep their CA bundle in different places.
const CA_BUNDLES = ['/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/ca-bundle.pem', '/etc/ssl/cert.pem'];
const KEYS = ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'errorCode', 'errorMessage', 'followedBy', 'bittorrent'];

let ctx = null;            // from the plugin host: helper(), route(), settings(), emit(), changed(), uniquePath()
let proc = null, rpcPort = 0, secret = '', config = '';   // the running aria2c, and the route and torrent choice it runs with
let items = [];            // { id, name, path, url, options, added, paused, torrent, started, state, done, total, speed, error }
let status = '', timer = null, queue = Promise.resolve();
const file = name => path.join(app.getPath('userData'), name);
const final = d => d.state === 'complete' || d.state === 'error';
const randomHex = n => crypto.randomBytes(n).toString('hex');

function save() {
  const keep = items.filter(d => d.state !== 'complete')
    .map(({ id, name, path, url, options, added, paused, torrent, started }) => ({ id, name, path, url, options, added, paused, torrent, started }));
  try { fs.writeFileSync(file('fast-downloads.json'), JSON.stringify(keep), { mode: 0o600 }); } catch (e) { console.error('fast-downloads:', e.message); }
}

async function rpc(method, ...params) {
  const r = await fetch(`http://127.0.0.1:${rpcPort}/jsonrpc`, { method: 'POST', signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 'h', method, params: method.startsWith('system.') ? params : [`token:${secret}`, ...params] }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  s.on('error', reject);
});

/** Torrents run only when the setting is on and the VPN isn't Tor. */
const torrentsAllowed = () => !!ctx.settings().torrents && !ctx.route().tor;

async function launch(route) {
  const bin = ctx.helper('aria2c');
  if (!bin) { status = 'The download component is missing, so downloads use the built-in downloader.'; return; }
  rpcPort = await freePort();
  secret = randomHex(16);
  const session = file('aria2.session');
  try { fs.writeFileSync(session, lib.aria2Session(fs.readFileSync(session, 'utf8')), { mode: 0o600 }); } catch {}
  const args = lib.aria2Args({ port: rpcPort, secret, dir: app.getPath('downloads'), session, resume: fs.existsSync(session),
    split: Math.round(ctx.settings().split), proxy: route.proxy, torrents: torrentsAllowed(), pid: process.pid,
    caBundle: process.platform === 'linux' ? CA_BUNDLES.find(f => fs.existsSync(f)) : null });
  const p = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
  p.on('error', () => {});
  // Stopped on its own: try again shortly (not at once, in case it can't run at all).
  p.on('exit', () => { if (proc === p) { proc = null; config = ''; status = 'The download component stopped. Trying again…'; setTimeout(() => ctx && sync(), 5000); } });
  proc = p;
  for (const end = Date.now() + 5000; ; await new Promise(r => setTimeout(r, 100))) {
    if (proc !== p) throw new Error('aria2c exited');
    try { await rpc('aria2.getVersion'); break; } catch (e) { if (Date.now() > end) throw e; }
  }
  // Every download comes back paused (--pause): start the ones that should run, drop the ones cancelled meanwhile.
  const ours = new Set(items.map(d => d.id));
  for (const s of await rpc('aria2.tellWaiting', 0, 10000, ['gid'])) if (!ours.has(s.gid)) await rpc('aria2.forceRemove', s.gid).catch(() => {});
  for (const d of items) {
    if (final(d)) continue;
    if (!d.added) {
      try { await rpc('aria2.addUri', [d.url], { ...d.options, gid: d.id, pause: 'true' }); d.added = true; } catch (e) { d.state = 'error'; d.error = e.message; continue; }
    }
    if (!d.paused && (!d.torrent || torrentsAllowed())) await rpc('aria2.unpause', d.id).catch(() => {});
  }
  save();
}

async function shutdown() {
  const p = proc;
  if (!p) return;
  proc = null; config = '';
  const gone = p.exitCode !== null ? null : new Promise(r => { p.once('exit', r); setTimeout(r, 3000); });
  await rpc('aria2.forceShutdown').catch(() => {});   // writes the session file on its way out
  await gone;
  try { p.kill(); } catch {}
}

/** Brings aria2 in line with the route and settings: started, restarted with a new proxy, or stopped while held. */
function sync() {
  queue = queue.then(async () => {
    if (!ctx) { await shutdown(); return; }
    const route = ctx.route();
    const want = route.hold ? '' : JSON.stringify({ proxy: route.proxy, torrents: torrentsAllowed() });
    if (want !== config || (want && !proc)) {
      await shutdown();
      status = route.hold ? 'Downloads wait until the VPN connects.' : '';
      if (want) {
        try { await launch(route); config = want; } catch (e) { status = `Couldn't start the download component: ${e.message}`; await shutdown(); }
      }
    }
    for (const d of items) if (!final(d)) d.state = d.paused ? 'paused' : !proc ? 'held' : d.state === 'held' ? 'waiting' : d.state;
    await poll();
  }).catch(e => console.error('fast-downloads:', e));
  return queue;
}

/** Progress from aria2, about once a second while anything is going on. */
async function poll() {
  clearTimeout(timer);
  if (!ctx) return;
  if (proc && config) {
    const live = items.filter(d => d.added && !final(d));
    try {
      const res = live.length ? await rpc('system.multicall', live.map(d => ({ methodName: 'aria2.tellStatus', params: [`token:${secret}`, d.id, KEYS] }))) : [];
      let changed = false;
      res.forEach((r, i) => {
        const d = live[i], s = Array.isArray(r) ? r[0] : null;
        if (!s) return;
        // A .torrent file or magnet link became the torrent itself: follow it.
        if (s.followedBy?.length) { d.id = s.followedBy[0]; d.torrent = true; changed = true; return; }
        if (s.bittorrent?.info?.name && d.name !== s.bittorrent.info.name) { d.name = s.bittorrent.info.name; d.path = path.join(app.getPath('downloads'), d.name); d.torrent = true; changed = true; }
        const before = d.state, last = { done: d.done, at: d.at };
        Object.assign(d, lib.aria2Item(s), { at: Date.now() });
        // Speed over the last poll: aria2's own figure jumps for a moment after a resume.
        d.speed = d.state === 'active' && before === 'active' && last.at ? Math.max(0, d.done - last.done) * 1000 / (d.at - last.at) : 0;
        if (d.state === 'removed') { items.splice(items.indexOf(d), 1); changed = true; }
        else if (before !== d.state) changed = true;
      });
      if (changed) save();
    } catch {}
  }
  ctx.emit('progress', list());
  ctx.changed();
  if (proc && items.some(d => !final(d))) timer = setTimeout(poll, 1000);
}

/** For the popup and the Downloads page. */
function list() {
  return { status, downloads: items.map(({ id, name, state, done, total, speed, error, started }) => ({ id, name, state, done, total, speed, error, started })) };
}

/** Called for every download the browser would start; returns true when it's taken (the caller cancels the built-in one). */
function take(item, wc) {
  const url = item.getURLChain().at(-1) || item.getURL();
  // aria2 missing, or not running though nothing holds it (it failed to start): the built-in downloader does it.
  if (!ctx || !/^https?:/i.test(url) || !ctx.helper('aria2c') || (!proc && !ctx.route().hold)) return false;
  if (wc && !wc.isDestroyed() && !wc.session.isPersistent()) return false;   // a private tab's: the saved list would have its cookies
  const p = ctx.uniquePath(app.getPath('downloads'), item.getFilename() || 'download', f => items.some(d => d.path === f));
  const split = Math.round(ctx.settings().split);
  const d = { id: randomHex(8), name: path.basename(p), path: p, url, added: false, paused: false, torrent: false, started: Date.now(),
    state: proc ? 'waiting' : 'held', done: 0, total: item.getTotalBytes() || 0, speed: 0, error: '',
    options: { dir: path.dirname(p), out: path.basename(p), split: String(split), 'max-connection-per-server': String(Math.min(16, split)),
      'user-agent': wc?.getUserAgent?.() || app.userAgentFallback, 'follow-torrent': String(torrentsAllowed()) } };
  const referrer = wc && !wc.isDestroyed() ? wc.getURL() : '';
  if (/^https?:/i.test(referrer)) d.options.referer = referrer;
  items.push(d);
  // Cookies of the page's session, so downloads that need a sign-in work.
  (wc?.session || require('electron').session.defaultSession).cookies.get({ url }).then(cookies => {
    if (cookies.length) d.options.header = [`Cookie: ${cookies.map(c => `${c.name}=${c.value}`).join('; ')}`];
  }).catch(() => {}).finally(() => add(d));
  return true;
}

/** A magnet link: only with torrents allowed. Returns whether it was taken. */
function magnet(url) {
  if (!ctx || !torrentsAllowed()) return false;
  const name = new URL(url).searchParams.get('dn') || 'Torrent';
  items.push({ id: randomHex(8), name, path: path.join(app.getPath('downloads'), name), url, added: false, paused: false, torrent: true, started: Date.now(),
    state: proc ? 'waiting' : 'held', done: 0, total: 0, speed: 0, error: '', options: { dir: app.getPath('downloads') } });
  add(items.at(-1));
  return true;
}

function add(d) {
  queue = queue.then(async () => {
    if (proc && config && !d.added && items.includes(d)) {
      try { await rpc('aria2.addUri', [d.url], { ...d.options, gid: d.id }); d.added = true; } catch (e) { d.state = 'error'; d.error = e.message; }
    }
    save();
    await poll();
  });
}

const find = id => items.find(d => d.id === id);
const calls = {
  list,
  async pause({ id } = {}) {
    const d = find(id);
    if (!d || final(d)) return;
    d.paused = true;
    if (proc && d.added) await rpc('aria2.forcePause', d.id).catch(() => {});
    d.state = 'paused';
    save();
    await poll();
  },
  async resume({ id } = {}) {
    const d = find(id);
    if (!d) return;
    if (d.torrent && !torrentsAllowed()) { status = ctx.route().tor ? 'Torrents never run over Tor.' : 'Torrents are off in the plugin\'s settings.'; await poll(); return; }
    d.paused = false;
    // A failed download starts again from where it got to.
    if (d.state === 'error' && proc) { await rpc('aria2.removeDownloadResult', d.id).catch(() => {}); d.added = false; d.state = 'waiting'; add(d); return; }
    if (proc && d.added) await rpc('aria2.unpause', d.id).catch(() => {});
    d.state = proc ? 'waiting' : 'held';
    save();
    await poll();
  },
  async cancel({ id } = {}) {
    const d = find(id);
    if (!d) return;
    items.splice(items.indexOf(d), 1);
    if (proc && d.added) {
      await rpc('aria2.forceRemove', d.id).catch(() => {});
      for (let i = 0; i < 20 && (await rpc('aria2.tellStatus', d.id, ['status']).catch(() => null))?.status === 'active'; i++) await new Promise(r => setTimeout(r, 100));
    }
    if (!d.torrent) for (const f of [d.path, d.path + '.aria2']) fs.rmSync(f, { force: true });
    save();
    await poll();
  },
  reveal({ id } = {}) { const d = find(id); if (d) shell.showItemInFolder(d.path); },
  openFolder() { shell.openPath(app.getPath('downloads')); },
};

module.exports = {
  /** The plugin was turned on (or the app started with it on). */
  start(c) {
    ctx = c;
    try { items = JSON.parse(fs.readFileSync(file('fast-downloads.json'), 'utf8')).map(d => ({ ...d, state: d.paused ? 'paused' : 'held', done: 0, total: 0, speed: 0, error: '' })); } catch { items = []; }
    sync();
  },
  /** Turned off, or the app is quitting: aria2 saves its session and exits; the list stays for next time. */
  stop() { clearTimeout(timer); ctx = null; items = []; status = ''; return sync(); },
  routeChanged: () => ctx && sync(),
  settingsChanged: () => ctx && sync(),
  take, magnet, list, calls,
};
