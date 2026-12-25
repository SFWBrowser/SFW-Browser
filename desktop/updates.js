// Automatic updates, as ../updates.swift does them on macOS: the newest release's update.json, signed with a key that is
// on no server, names the installer (Windows) or the AppImage (Linux) with its size and SHA-256. Checked at launch and
// every 6 hours over the pages' route. A version found at launch installs at once and the browser opens again with its
// tabs, unless it's in use by then; any other waits for the next launch.
const { app, session, webContents } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('./lib');

// The variables are for the tests.
const BASE = process.env.SFWB_UPDATE_BASE || 'https://github.com/SFWBrowser/SFW-Browser/releases';
const KEY = process.env.SFWB_UPDATE_KEY || lib.UPDATE_KEY;
const WIN = process.platform === 'win32', IMAGE = process.env.APPIMAGE;
// The portable Windows version is a zip with a "data" folder beside the app, where it keeps everything (main.js). It says
// when a new version is out but doesn't put it in: the installer would install another copy. The variable is for the tests.
const PORTABLE = process.env.SFWB_PORTABLE || (WIN && app.isPackaged && path.join(path.dirname(process.execPath), 'data'));
const portable = !!PORTABLE && fs.existsSync(PORTABLE);
const EVERY = 6 * 3600e3;

let ctx = null;            // { route(), changed(), mayRestart(), get/set automatic, get/set tried }
let state = 'idle';        // idle | held | checking | latest | downloading | ready | failed | unsupported | out (portable)
let version = '', progress = 0, error = '';
let busy = false, atLaunch = false, launched = 0, used = false, declined = false;

const folder = () => path.join(app.getPath('userData'), 'update');
/** What this copy can be replaced by: the installed Windows app, or an AppImage. */
const kind = () => portable ? null : app.isPackaged && WIN ? 'win' : app.isPackaged && process.platform === 'linux' && IMAGE ? 'linux' : null;
/** The newer version that is downloaded, checked and waiting: { version, file, sha256 }, or null. */
function waiting() {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(folder(), 'ready.json'), 'utf8'));
    return lib.newerVersion(w.version, app.getVersion()) && fs.existsSync(path.join(folder(), w.file)) ? w : null;
  } catch { return null; }
}
function set(s, more = '') { state = s; error = more; ctx?.changed(); }

/** Whether this user can replace the app without being asked for an administrator's password. */
function writable() {
  if (!kind()) return false;
  const probe = path.join(path.dirname(WIN ? process.execPath : IMAGE), `.sfwb-${process.pid}`);
  try { fs.writeFileSync(probe, ''); fs.rmSync(probe); return true; } catch { return false; }
}
/** Starts installing the waiting version; the caller quits, and the new version opens. Throws if it can't. */
function install(c = ctx) {
  const w = waiting(), file = path.join(folder(), w.file);
  c.tried = w.version;
  // Checked again: it may have been waiting here for days.
  if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== w.sha256) {
    fs.rmSync(folder(), { recursive: true, force: true });
    throw new Error('the downloaded file has changed');
  }
  if (WIN) {
    // Silent, into the folder it's installed in; it asks for an administrator if it was installed for everyone.
    spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const next = IMAGE + '.new';
  try {
    fs.copyFileSync(file, next);
    fs.chmodSync(next, 0o755);
    fs.renameSync(next, IMAGE);
  } catch (e) { fs.rmSync(next, { force: true }); throw e; }
  // Opened once this process, and with it the lock that allows one browser at a time, is gone.
  const env = { ...process.env };
  for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete env[k];
  spawn('/bin/sh', ['-c', 'n=0; p=$1; shift; while kill -0 $p 2>/dev/null && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done; exec "$@"', 'sh',
    String(process.pid), IMAGE, ...process.argv.slice(1).filter(a => a.startsWith('--'))], { detached: true, stdio: 'ignore', cwd: '/', env }).unref();
}

function done(s, more) {
  busy = false;
  const w = kind() && waiting();
  if (w) { version = w.version; set('ready'); } else set(s, more);
  if (w && ctx.automatic && atLaunch && !declined && !used && Date.now() - launched < 90e3 && ctx.tried !== w.version && ctx.mayRestart() && writable()) restart();
}
function restart() {
  try { install(); app.quit(); } catch (e) { set('failed', `The update couldn't be installed (${e.message}). Download the new version from the website.`); }
}

async function check() {
  if (!kind() && !portable) return set('unsupported');
  if (busy) return;
  const w = kind() && waiting(), route = ctx.route();
  if (w) { version = w.version; set('ready'); }   // a still newer one may replace it below
  if (route.hold) { if (!w) set('held'); return; }
  busy = true;
  if (!w) set('checking');
  try {
    const ses = session.fromPartition('sfwb-updates');   // in memory, shares nothing with the tabs
    await ses.setProxy(route.proxy ? { proxyRules: route.proxy } : { mode: 'direct' });
    const get = u => ses.fetch(BASE + u, { cache: 'no-store' });
    const res = await get('/latest/download/update.json');
    if (res.status === 404) return done('latest');   // the newest release's update.json isn't up yet
    if (!res.ok) return done('failed', `Couldn't check for updates: the server answered ${res.status}.`);
    const m = lib.updateManifest(await res.text(), KEY);
    if (!m) return done('failed', "The update isn't signed by SFW Browser, so it was ignored.");
    const f = m.files[kind() || 'win'];
    if (!f || !lib.newerVersion(m.version, w?.version || app.getVersion())) return done('latest');
    version = m.version;
    if (portable) return done('out');
    progress = 0;
    set('downloading');
    const r = await get(`/download/v${m.version}/${f.name}`);
    if (!r.ok) return done('failed', `The update couldn't be downloaded: the server answered ${r.status}.`);
    fs.rmSync(folder(), { recursive: true, force: true });
    fs.mkdirSync(folder(), { recursive: true });
    const file = path.join(folder(), f.name), out = fs.createWriteStream(file), hash = crypto.createHash('sha256');
    const wrote = new Promise((ok, fail) => { out.on('close', ok); out.on('error', fail); });
    wrote.catch(() => {});
    let n = 0;
    for await (const chunk of r.body) {
      n += chunk.length;
      if (n > f.size || out.destroyed) break;
      hash.update(chunk);
      if (!out.write(chunk)) await Promise.race([new Promise(ok => out.once('drain', ok)), wrote]);
      if (n / f.size - progress >= 0.01) { progress = n / f.size; ctx.changed(); }
    }
    out.end();
    await wrote;
    if (n !== f.size || hash.digest('hex') !== f.sha256) {
      fs.rmSync(folder(), { recursive: true, force: true });
      return done('failed', "The update didn't pass its checks, so it was deleted.");
    }
    fs.writeFileSync(path.join(folder(), 'ready.json'), JSON.stringify({ version: m.version, file: f.name, sha256: f.sha256 }));
    done('ready');
  } catch (e) {
    done('failed', `The update couldn't be downloaded: ${e.message}`);
  }
}

module.exports = {
  /** At launch, before any window: installs the version that's waiting. True when the browser is about to open again. */
  installAtLaunch(c) {
    if (c.tried && !lib.newerVersion(c.tried, app.getVersion())) c.tried = undefined;
    const w = kind() && waiting();
    if (!w || !c.automatic || c.tried === w.version || !writable()) return false;
    try { install(c); return true; } catch { return false; }
  },
  start(c) {
    ctx = c;
    // What the last update left. On Windows its installer is still running when it opens the new version, and can't be
    // deleted for a few seconds.
    const clean = waiting() ? Promise.resolve() : fs.promises.rm(folder(), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
    launched = Date.now();
    atLaunch = true;
    const watch = wc => wc.on('input-event', (_e, i) => { if (['mouseDown', 'rawKeyDown', 'keyDown'].includes(i.type)) used = true; });
    webContents.getAllWebContents().forEach(watch);
    app.on('web-contents-created', (_e, wc) => watch(wc));
    setInterval(() => { atLaunch = false; if (ctx.automatic) check(); }, EVERY).unref();
    if (!kind() && !portable) set('unsupported'); else if (ctx.automatic) clean.then(check);
  },
  check, restart, portable: portable && PORTABLE,
  decline() { declined = true; ctx.changed(); },
  routeChanged() { if (state === 'held') check(); },
  /** The note in the window: only for the update at launch, while it may still restart the browser (the portable version: until it's sent away). */
  note: () => state === 'out' && atLaunch && !declined && ctx.automatic ? `${version} is out: see Settings` : state === 'downloading' && atLaunch && !declined && !used && ctx.automatic && writable() ? `Updating to ${version}: ${Math.floor(progress * 100)}%` : null,
  status() {
    const v = `Version ${app.getVersion()}`;
    return { ready: state === 'ready', text: {
      idle: v, unsupported: `${v}. This copy can't update itself.`, held: `${v}. Waiting for the VPN to connect.`, checking: 'Checking for updates…',
      latest: `${v} is the newest.`, out: `${v}. ${version} is out: download the portable zip from the website and replace everything but the data folder.`, downloading: `Downloading ${version}: ${Math.floor(progress * 100)}%`,
      ready: writable() ? `${version} is ready: it installs the next time the browser opens.` : `${version} is ready. Installing it needs an administrator.`,
    }[state] ?? error };
  },
};
