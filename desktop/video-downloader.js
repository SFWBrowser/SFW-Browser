// Video Downloader, the host side of the official plugin (../plugins/video-downloader). Its page.js puts a button over
// playing videos; asked here, yt-dlp -J finds the qualities, and the one picked is saved with yt-dlp and ffmpeg into
// Videos/SFW Browser, the offline library the popup lists and sfwb://offline/<id> plays. Every transfer takes the pages'
// route: with the VPN on and up, its local HTTP proxy; on but down, nothing starts (running downloads stop and wait);
// off, direct. Protected (DRM) videos are refused and never worked around.
// yt-dlp and ffmpeg aren't bundled: turned on, the plugin first downloads them (lib.VIDEO_HELPERS) on that same route,
// checks them, and unpacks them into userData/helpers/video/<version>/; only then does it run.
const { app, session, shell, webContents: allWebContents } = require('electron');
const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { Readable } = require('stream');
const lib = require('./lib');

const PROTECTED = "This video is protected and can't be saved.";
const HELD = 'Waiting for the VPN to connect: downloads start when it is up.';
const NOTHING = 'No video to save was found on this page.';
const PROXY_ENV = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];

let ctx = null;            // from the plugin host: route(), emit(), dir, openTab(), uniquePath(), pluginsChanged(), setupChanged(), disable()
let jobs = [];             // { id, title, site, url, referer, key, quality, state, done, total, speed, error, proc, proxy, want }
let script = null, emitTimer = null, setupDirty = false;
const running = new Set();  // every yt-dlp, downloads and lookups alike
const probes = new Map();  // token -> { url, referer, title, site, options }
const folder = () => path.join(app.getPath('videos'), 'SFW Browser');
const partial = id => path.join(folder(), '.partial', id);
const data = name => path.join(app.getPath('userData'), name);
const randomId = () => crypto.randomBytes(8).toString('hex');
const site = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

// MARK: the helpers

const pins = () => lib.VIDEO_HELPERS.platforms[lib.videoPlatform(process.platform, process.arch)];
const helpersRoot = () => path.join(app.getPath('userData'), 'helpers', 'video');
const helpersDir = () => path.join(helpersRoot(), lib.VIDEO_HELPERS.version);
const helper = name => path.join(helpersDir(), pins()[name].exe);
/** Written last into the helpers' folder: which archives were unpacked there. */
const stamp = () => Object.values(pins()).map(f => f.sha256).join('\n');
const MB = n => (n / 1048576).toFixed(1) + ' MB';
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : process.platform === 'darwin' ? '/usr/bin/tar' : 'tar';
let ready = false;
/** state: idle (off) | held | downloading | installing | error | unsupported | ready. */
let setup = { state: 'idle', done: 0, total: 0, error: '' };
let install = null;        // the download under way: { abort, proxy, restart }

function isReady() {
  const p = pins();
  if (!p) return false;
  try {
    return fs.readFileSync(path.join(helpersDir(), '.verified'), 'utf8') === stamp() && Object.values(p).every(f => fs.existsSync(path.join(helpersDir(), f.exe)));
  } catch { return false; }
}
function setSetup(s) { setup = { done: 0, total: 0, error: '', ...s }; setupDirty = true; changed(); }

/** Downloads the archives one by one on the pages' route (none while it's held), each checked against its pinned size
 *  and SHA-256 as it comes, then unpacks them with the system's tar into a new folder that becomes the helpers' one. A
 *  bad download is deleted; anything cut short is too. */
async function download() {
  const p = pins();
  if (!ctx || ready || install) return;
  if (!p) return setSetup({ state: 'unsupported', error: "Video Downloader isn't available for this computer yet." });
  const files = Object.values(p), total = files.reduce((n, f) => n + f.size, 0), route = ctx.route();
  if (route.hold) return setSetup({ state: 'held', total });
  const me = install = { abort: new AbortController(), proxy: route.proxy, restart: false };
  const tmp = path.join(helpersRoot(), '.download-' + randomId());
  setSetup({ state: 'downloading', total });
  try {
    fs.mkdirSync(tmp, { recursive: true });
    const ses = session.fromPartition('sfwb-helpers');   // in memory, shares nothing with the tabs
    await ses.setProxy(route.proxy ? { proxyRules: route.proxy } : { mode: 'direct' });
    let before = 0;
    for (const f of files) {
      const res = await ses.fetch(lib.VIDEO_HELPERS.base + f.file, { signal: me.abort.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`The download failed: the server answered ${res.status}.`);
      const file = path.join(tmp, f.file), out = fs.createWriteStream(file), hash = crypto.createHash('sha256');
      let n = 0;
      try {
        for await (const chunk of res.body) {
          n += chunk.length;
          if (n > f.size) break;
          hash.update(chunk);
          if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
          setup.done = before + n;
          setupDirty = true;
          changed();
        }
      } finally { await new Promise(r => out.end(r)); }
      if (n !== f.size || hash.digest('hex') !== f.sha256) {
        fs.rmSync(file, { force: true });
        throw new Error("The download didn't match its checksum, so it was deleted. Try again later.");
      }
      before += f.size;
    }
    setSetup({ state: 'installing', total });
    const into = path.join(tmp, 'helpers');
    fs.mkdirSync(into);
    for (const f of files) {
      await new Promise((ok, fail) => execFile(TAR, ['-xzf', path.join(tmp, f.file), '-C', into], { windowsHide: true },
        e => e ? fail(new Error("The download couldn't be unpacked.")) : ok()));
      fs.chmodSync(path.join(into, f.exe), 0o755);
    }
    fs.writeFileSync(path.join(into, '.verified'), stamp());
    if (install !== me) return;
    fs.rmSync(helpersDir(), { recursive: true, force: true });
    fs.renameSync(into, helpersDir());
    for (const d of fs.readdirSync(helpersRoot())) if (d !== lib.VIDEO_HELPERS.version && !d.startsWith('.download-')) fs.rmSync(path.join(helpersRoot(), d), { recursive: true, force: true });
    ready = true;
    setSetup({ state: 'ready' });
    showButtons();
    ctx.pluginsChanged();
  } catch (e) {
    if (install === me && !me.abort.signal.aborted) setSetup({ state: 'error', total, error: /^The download/.test(e.message) ? e.message : `The download failed: ${e.message}.` });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (install === me) install = null;
  }
  if (me.restart && ctx) download();
}
/** Stops the download under way; with `restart`, it starts over (on the route of the moment). */
function stopDownload(restart = false) {
  if (!install) return;
  install.restart = restart;
  install.abort.abort();
  if (!restart) install = null;
}

/** The saved videos, oldest first; those whose file is gone are left out. */
function library() {
  try { return JSON.parse(fs.readFileSync(data('videos.json'), 'utf8')).filter(v => v && fs.existsSync(v.file)); } catch { return []; }
}
const saveLibrary = all => fs.writeFileSync(data('videos.json'), JSON.stringify(all));

/** yt-dlp with the route's proxy (and none from the environment), its output read line by line. */
function ytdlp(args, onLine = () => {}) {
  const env = { ...process.env };
  for (const k of PROXY_ENV) delete env[k];
  // A process group of its own (not on Windows), so stopping it also stops the ffmpeg it started.
  const p = spawn(helper('yt-dlp'), args, { env, windowsHide: true, detached: process.platform !== 'win32' });
  p.on('error', () => {});
  running.add(p);
  p.on('close', () => running.delete(p));
  let out = '', err = '';
  p.stdout.setEncoding('utf8');
  readline.createInterface({ input: p.stdout }).on('line', l => { out += l + '\n'; onLine(l); });
  readline.createInterface({ input: p.stderr }).on('line', l => { if (/^ERROR:/.test(l)) err = l.replace(/^ERROR:\s*(\[[^\]]*\]\s*)?([^:]*: )?/, ''); });
  p.done = new Promise(r => p.on('close', code => r({ code, out, err })));
  return p;
}
function kill(p) {
  if (!p || p.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
  else try { process.kill(-p.pid, 'SIGTERM'); } catch { p.kill(); }
}

/** The page's cookies for its address, in a file only this user can read; yt-dlp gets it, and it's deleted after. */
async function cookieFile(wc, url) {
  const cookies = await wc.session.cookies.get({ url }).catch(() => []);
  if (!cookies.length) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-v-'));
  const f = path.join(dir, 'cookies.txt');
  fs.writeFileSync(f, lib.netscapeCookies(cookies), { mode: 0o600 });
  return f;
}
const dropCookies = f => { if (f) fs.rmSync(path.dirname(f), { recursive: true, force: true }); };

function args(o) {
  return lib.ytdlpArgs({ ffmpeg: helper('ffmpeg'), cache: data('yt-dlp-cache'), proxy: ctx.route().proxy, ...o });
}

/** The button asks what can be saved from the frame at `url` (the frame's real address); `src` is its video's own
 *  address, tried when yt-dlp knows nothing of the page. */
async function probe(url, src, wc) {
  if (lib.drmSite(url)) return { protected: true };
  if (ctx.route().hold) return { error: HELD };
  const tries = [url];
  if (/^https?:/i.test(src) && src !== url) tries.push(src);
  for (const u of tries) {
    const cookies = await cookieFile(wc, u);
    const r = await ytdlp(args({ url: u, cookies, userAgent: wc.getUserAgent(), referer: u === src ? url : null })).done;
    dropCookies(cookies);
    if (!ctx) return { error: NOTHING };
    if (/\bDRM\b/i.test(r.err)) return { protected: true };
    let info = null;
    try { info = r.code === 0 ? JSON.parse(r.out) : null; } catch {}
    const options = info && lib.videoOptions(info);
    if (!options) {
      if (info?.formats?.some(f => f.has_drm === true)) return { protected: true };
      continue;
    }
    const token = randomId();
    // A stream's own address is named after its playlist ("master"): the page's title says more.
    const name = u === src && lib.isStream(info) && !wc.isDestroyed() ? lib.videoFileName(wc.getTitle()) : '';
    probes.set(token, { url: u, referer: u === src ? url : null, title: name || String(info.title || 'Video'), name, site: site(url), options });
    if (probes.size > 30) probes.delete(probes.keys().next().value);
    return { token, options };
  }
  return { error: NOTHING };
}

/** The quality picked: a download starts. */
function get(token, key, wc) {
  const p = probes.get(token), o = p?.options.find(o => o.key === key);
  if (!o) return { error: 'Open the menu again: this choice is no longer there.' };
  const job = { id: randomId(), title: p.title, name: p.name, site: p.site, url: p.url, referer: p.referer, key, quality: o.label, state: 'waiting',
    done: 0, total: 0, speed: 0, error: '', wc, proc: null, proxy: null, want: null };
  jobs.push(job);
  run(job);
  return { ok: true };
}

async function run(job) {
  if (!ctx || job.proc || !jobs.includes(job)) return;
  const route = ctx.route();
  if (route.hold) { job.state = 'held'; job.speed = 0; return changed(); }
  job.state = 'active';
  job.error = '';
  job.proxy = route.proxy;
  job.want = null;
  fs.mkdirSync(partial(job.id), { recursive: true });
  const cookies = job.wc.isDestroyed() ? null : await cookieFile(job.wc, job.url);
  let base = 0, last = { done: 0, total: 0 };
  const p = job.proc = ytdlp(args({ url: job.url, cookies, referer: job.referer, key: job.key, dir: partial(job.id),
    userAgent: job.wc.isDestroyed() ? app.userAgentFallback : job.wc.getUserAgent() }), line => {
    const pr = lib.ytdlpProgress(line);
    if (!pr) return;
    // Video and audio come one after the other: their sizes add up.
    if (pr.done < last.done) base += last.total || last.done;
    last = pr;
    Object.assign(job, { done: base + pr.done, total: pr.total ? base + pr.total : 0, speed: pr.speed });
    changed();
  });
  changed();
  const r = await p.done;
  dropCookies(cookies);
  if (job.proc !== p) return;
  job.proc = null;
  job.speed = 0;
  if (!jobs.includes(job)) { fs.rmSync(partial(job.id), { recursive: true, force: true }); return changed(); }   // cancelled
  if (job.want === 'paused') job.state = 'paused';
  else if (job.want === 'restart') return run(job);
  else if (r.code === 0) return finish(job);
  else { job.state = 'error'; job.error = /\bDRM\b/i.test(r.err) ? PROTECTED : r.err || 'The download failed.'; }
  changed();
}

/** Done: the video goes into the library folder, its thumbnail (if the site has one) into the app's data folder. */
function finish(job) {
  try { save(job); } catch (e) { job.state = 'error'; job.error = `Couldn't save the video: ${e.message}`; changed(); }
}
function save(job) {
  const dir = partial(job.id);
  const files = fs.readdirSync(dir).filter(f => !/\.(part|ytdl|tmp)$|\.part-Frag/.test(f)).map(f => ({ f, size: fs.statSync(path.join(dir, f)).size }));
  const media = files.filter(x => !/\.(jpe?g|png|webp)$/i.test(x.f)).sort((a, b) => b.size - a.size)[0];
  if (!media) throw new Error('no file came');
  const file = ctx.uniquePath(folder(), job.name ? job.name + path.extname(media.f) : media.f);
  fs.renameSync(path.join(dir, media.f), file);
  const image = files.find(x => /\.(jpe?g|png|webp)$/i.test(x.f) && x.size < 400000);
  let thumb = null;
  if (image) {
    fs.mkdirSync(data('video-thumbs'), { recursive: true });
    thumb = data(path.join('video-thumbs', job.id + path.extname(image.f).toLowerCase()));
    fs.renameSync(path.join(dir, image.f), thumb);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  saveLibrary([...library(), { id: job.id, title: job.title, site: job.site, file, thumb, added: Date.now(), url: job.url }]);
  jobs.splice(jobs.indexOf(job), 1);
  changed();
}

function stopJob(job, want) {
  job.want = want;
  if (job.proc) kill(job.proc);
}

const thumbs = new Map();
function thumbData(f) {
  if (!f) return '';
  if (!thumbs.has(f)) {
    const type = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' }[path.extname(f)];
    try { thumbs.set(f, type ? `data:image/${type};base64,${fs.readFileSync(f).toString('base64')}` : ''); } catch { return ''; }
  }
  return thumbs.get(f);
}

/** For the popup: what's being saved and what has been. */
function list() {
  const held = !!ctx && ctx.route().hold && jobs.some(j => j.state === 'held');
  return {
    setup: setupInfo(),
    status: held ? HELD : '',
    jobs: jobs.map(({ id, title, site, quality, state, done, total, speed, error }) => ({ id, title, site, quality, state, done, total, speed, error })),
    videos: library().reverse().map(v => ({ id: v.id, title: v.title, site: v.site, size: fs.statSync(v.file).size, thumb: thumbData(v.thumb), added: v.added })),
  };
}
/** The helpers' download, for the popup and the Plugins page: state, a line to show, bytes done and in all. */
function setupInfo() {
  const { state, done, total, error } = setup;
  const text = { held: `Waiting for the VPN to connect: the download (${MB(total)}) starts when it is up.`,
    downloading: `Downloading yt-dlp and FFmpeg: ${MB(done)} of ${MB(total)}`, installing: 'Installing yt-dlp and FFmpeg' }[state] || error;
  return { state, text, done, total };
}
/** Tells the popup (and, when the download moved, the Plugins page), at most four times a second. */
function changed() {
  if (emitTimer || !ctx) return;
  emitTimer = setTimeout(() => {
    emitTimer = null;
    ctx?.emit('progress', list());
    if (setupDirty) { setupDirty = false; ctx?.setupChanged(); }
  }, 250);
}

const find = id => jobs.find(j => j.id === id);
const video = id => library().find(v => v.id === id);
const calls = {
  list,
  /** The helpers' download: again after an error; cancelled, the plugin goes back off. */
  retrySetup() { if (setup.state === 'error') download(); return list(); },
  cancelSetup() { stopDownload(); ctx?.disable(); },
  pause({ id } = {}) {
    const j = find(id);
    if (!j || j.state === 'error') return list();
    if (j.proc) stopJob(j, 'paused'); else j.state = 'paused';
    changed();
    return list();
  },
  resume({ id } = {}) { const j = find(id); if (j && !j.proc) run(j); return list(); },
  cancel({ id } = {}) {
    const j = find(id);
    if (!j) return list();
    jobs.splice(jobs.indexOf(j), 1);
    if (j.proc) stopJob(j, 'cancel'); else fs.rmSync(partial(j.id), { recursive: true, force: true });
    changed();
    return list();
  },
  play({ id } = {}) { if (video(id)) ctx.openTab(`sfwb://offline/${id}`); },
  reveal({ id } = {}) { const v = video(id); if (v) shell.showItemInFolder(v.file); },
  delete({ id } = {}) {
    const all = library(), v = all.find(x => x.id === id);
    if (!v) return list();
    fs.rmSync(v.file, { force: true });
    if (v.thumb) fs.rmSync(v.thumb, { force: true });
    saveLibrary(all.filter(x => x !== v));
    changed();
    return list();
  },
  openFolder() { fs.mkdirSync(folder(), { recursive: true }); shell.openPath(folder()); },
};

/** sfwb://offline/<id>: the page, and /<id>/video the file itself, with ranges so it can seek. Nothing from the network. */
function serve(req) {
  const [id, part] = new URL(req.url).pathname.slice(1).split('/');
  const v = video(id);
  if (!v) return new Response('Not found', { status: 404 });
  if (part !== 'video') return new Response(lib.offlinePage(v.title, id), { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': lib.OFFLINE_CSP } });
  const size = fs.statSync(v.file).size, r = lib.byteRange(req.headers.get('range'), size);
  const [start, end] = r || [0, size - 1];
  return new Response(Readable.toWeb(fs.createReadStream(v.file, { start, end })), { status: r ? 206 : 200, headers: {
    'content-type': lib.VIDEO_TYPES[path.extname(v.file).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes',
    'content-length': String(end - start + 1), ...(r ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) } });
}

const frames = () => allWebContents.getAllWebContents().flatMap(wc => wc.mainFrame?.framesInSubtree || []);
/** The website frames already open get the button (preload.js runs it there). */
function showButtons() {
  for (const f of frames()) if (/^https?:/i.test(f.url)) try { f.send('sfwb:videoOn', module.exports.script()); } catch {}
}

module.exports = {
  /** The plugin was turned on (or the app started with it on): its helpers are downloaded first if they aren't there
   *  (or are of another version). Downloads cut short by a quit leave nothing behind. */
  start(c) {
    ctx = c;
    fs.rmSync(path.join(folder(), '.partial'), { recursive: true, force: true });
    try { for (const d of fs.readdirSync(helpersRoot())) if (d.startsWith('.download-')) fs.rmSync(path.join(helpersRoot(), d), { recursive: true, force: true }); } catch {}
    ready = isReady();
    if (ready) { setup = { state: 'ready', done: 0, total: 0, error: '' }; showButtons(); }
    else download();
  },
  /** Whether videos are being saved. */
  busy: () => jobs.length > 0,
  /** Whether it can run: its helpers are there. Until then, only its popup and the Plugins page see it. */
  ready: () => ready,
  setup: setupInfo,
  /** Turned off, or the app is quitting: downloads stop and their parts go; the buttons leave the open pages. */
  stop() {
    stopDownload();
    setup = { state: 'idle', done: 0, total: 0, error: '' };
    for (const p of running) kill(p);
    for (const j of jobs) fs.rmSync(partial(j.id), { recursive: true, force: true });
    jobs = [];
    probes.clear();
    ctx = null;
    clearTimeout(emitTimer); emitTimer = null;
    for (const f of frames()) try { f.send('sfwb:videoOff'); } catch {}
  },
  /** The VPN came up, went down or changed: running downloads start again on the new route, held ones go on. */
  routeChanged() {
    const route = ctx.route();
    if (install && (route.hold || route.proxy !== install.proxy)) stopDownload(true);
    else if (setup.state === 'held' && !route.hold) download();
    for (const j of jobs) {
      if (j.proc && (route.hold || route.proxy !== j.proxy)) stopJob(j, 'restart');
      else if (j.state === 'held' && !route.hold) run(j);
    }
  },
  /** page.js, for the website frames (see main.js, sfwb:scripts). */
  script: () => script ??= fs.readFileSync(path.join(ctx.dir, 'page.js'), 'utf8'),
  /** A message from page.js in frame `frame` of the tab `wc`. */
  async page(frame, wc, msg) {
    const url = frame?.url || '';
    if (!/^https?:/i.test(url)) throw new Error('refused');
    if (msg?.op === 'probe') return probe(url, typeof msg.src === 'string' ? msg.src : '', wc);
    if (msg?.op === 'get') return get(String(msg.token), String(msg.key), wc);
    throw new Error('unknown request');
  },
  serve, list, calls,
};
