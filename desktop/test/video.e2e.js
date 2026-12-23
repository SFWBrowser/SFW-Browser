// Video Downloader end to end, offline: off by default; turned on, its helpers are downloaded first (from a stand-in
// for the GitHub release, which redirects as GitHub does: progress on the Plugins page and in the popup, an archive
// changed on the way refused, Try Again, Cancel, held while the VPN is on but down) and run from userData; then the button over a playing video (only in the browser's own script world), its
// quality menu from yt-dlp (a plain <video src> file and an HLS stream with two renditions), saving with progress, pause,
// resume and cancel from the popup, the offline library (play in a tab with no network, delete), protected videos
// refused (a page using Encrypted Media Extensions, a stream yt-dlp reports as DRM, a known DRM site), holding while
// the VPN is on but down, and turning the plugin off (no button, no yt-dlp).
// Run: npm run test:video   (PLAYWRIGHT=<path to the playwright package> if it isn't installed here; needs the helper
// archives in ../build/helpers-video-1/, from ../scripts/video-helpers.sh). SHOTS=<folder> keeps screenshots of the test's own windows.
// Network: only 127.0.0.1, served by this test; every other host fails to resolve. The VPN is off, then on but down.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');

const DIR = path.join(__dirname, '..');
const MAIN = path.join(DIR, 'main.js');
const lib = require('../lib');
const H = lib.VIDEO_HELPERS, PINS = H.platforms[lib.videoPlatform(process.platform, process.arch)];
const ARCHIVES = path.join(DIR, '..', 'build', 'helpers-video-1');
const PROTECTED = "This video is protected and can't be saved.";
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// The media, made with the helpers' ffmpeg, and the pages that play it. ?slow: HLS segments come one a second.
const MEDIA = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-media-'));
execFileSync('tar', ['-xzf', path.join(ARCHIVES, PINS.ffmpeg.file), '-C', MEDIA, path.basename(PINS.ffmpeg.exe)]);
const FFMPEG = path.join(MEDIA, path.basename(PINS.ffmpeg.exe));
execFileSync('sh', [path.join(DIR, '..', 'tests', 'make-video.sh'), FFMPEG, MEDIA]);
// The release: /release/<file> redirects to /blob/<file>, as GitHub's do; /slow/release/<file> sends 4 MB a second.
// bad-ffmpeg.tar.gz is ffmpeg's archive changed on the way (one byte, same size).
const BAD = fs.readFileSync(path.join(ARCHIVES, PINS.ffmpeg.file));
BAD[1000000] ^= 1;
function release(req, res, u) {
  const m = /^(\/slow)?\/(release|blob)\/([\w.-]+)$/.exec(u);
  if (m[2] === 'release') { res.writeHead(302, { location: `${m[1] || ''}/blob/${m[3]}` }); return res.end(); }
  const f = path.join(ARCHIVES, m[3]);
  if (m[3] !== 'bad-ffmpeg.tar.gz' && !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const body = m[3] === 'bad-ffmpeg.tar.gz' ? BAD : fs.readFileSync(f);
  res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': body.length });
  if (!m[1]) return res.end(body);
  let at = 0;
  const t = setInterval(() => {
    if (res.destroyed) { sent.push({ file: m[3], bytes: at }); return clearInterval(t); }
    res.write(body.subarray(at, at += 400000));
    if (at >= body.length) { clearInterval(t); res.end(); }
  }, 100);
}
const sent = [];
const VIDEO = 'muted autoplay loop playsinline style="position:absolute;left:20px;top:60px;width:640px;height:360px"';
const PAGES = {
  '/plain.html': `<!doctype html><title>Plain</title><video id="v" src="/media/test.mp4" ${VIDEO}></video>`,
  '/hls.html': `<!doctype html><title>HLS test</title><video id="v" ${VIDEO}><source src="/media/hls/master.m3u8" type="application/x-mpegURL"><source src="/media/test.mp4" type="video/mp4"></video>`,
  // The page's HTML names no video, and its playlist (a .txt) is refused to anything asking for a page.
  '/player.html': `<!doctype html><title>Show: 11/12</title><video id="v" ${VIDEO}></video><script>v.src = ['', 'media', 'hls', 'master' + '.txt'].join('/');</script>`,
  '/csp.html': `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; media-src *; require-trusted-types-for 'script'"><title>Strict</title><video src="/media/test.mp4" width="640" height="360" muted autoplay loop playsinline></video>`,
  '/slow.html': `<!doctype html><title>Slow</title><video id="v" ${VIDEO}><source src="/media/hls/master.m3u8?slow" type="application/x-mpegURL"><source src="/media/test.mp4" type="video/mp4"></video>`,
  // Encrypted Media Extensions in use: the video asks for keys (a stand-in for Widevine or FairPlay).
  '/eme.html': `<!doctype html><title>Protected</title><video id="v" src="/media/test.mp4" ${VIDEO}></video>
    <script>v.addEventListener('playing', () => v.dispatchEvent(new Event('encrypted')), { once: true });</script>`,
  '/drm-hls.html': '<!doctype html><title>DRM stream</title><video src="/media/drm/index.m3u8"></video>',
};
const requests = [];
let slow = false, nextSegment = 0;
const server = http.createServer((req, res) => {
  const [u, q = ''] = req.url.split('?');
  requests.push({ url: u, ua: req.headers['user-agent'] || '' });
  if (/^(\/slow)?\/(release|blob)\//.test(u)) return release(req, res, u);
  if (PAGES[u]) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGES[u]); }
  if (u === '/media/hls/master.txt') {
    const page = /text\/html/.test(req.headers.accept || '');
    res.writeHead(200, { 'content-type': page ? 'text/html' : 'application/x-mpegURL' });
    return res.end(page ? 'security error' : fs.readFileSync(path.join(MEDIA, 'hls', 'master.m3u8')));
  }
  const f = path.join(MEDIA, path.normalize(u.replace(/^\/media\//, '')).replace(/^(\.\.[/\\])+/, ''));
  if (!u.startsWith('/media/') || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(f).size, m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const start = m ? Number(m[1]) : 0, end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  const type = { '.mp4': 'video/mp4', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t' }[path.extname(f)];
  // The slow stream's playlists point at slow segments.
  let body = fs.readFileSync(f).subarray(start, end + 1);
  if (q === 'slow' && f.endsWith('.m3u8')) body = Buffer.from(body.toString().replace(/^(?!#)(\S+)$/gm, '$1?slow'));
  res.writeHead(m ? 206 : 200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': body.length,
    ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
  if (!((q === 'slow' || slow) && f.endsWith('.ts'))) return res.end(body);
  // One after the other, however many are asked for at once.
  nextSegment = Math.max(nextSegment, Date.now()) + 1000;
  setTimeout(() => res.end(body), nextSegment - Date.now());
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const PORT = server.address().port, U = p => `http://127.0.0.1:${PORT}${p}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-video-'));
  const videos = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-videos-'));
  const shots = process.env.SHOTS;
  // No bundled helpers: with the VPN turned on, it then fails at once (no wireproxy) without contacting anything.
  const HELPERS = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-helpers-'));
  const readJSON = n => JSON.parse(fs.readFileSync(path.join(userData, n), 'utf8'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, panicShortcut: 'Alt+Shift+Z',
    vpn: 'off', dns: 'system', adblock: false }));
  fs.writeFileSync(path.join(userData, 'plugins.json'), JSON.stringify({ 'fast-downloads': { enabled: false } }));
  const ytdlpRunning = () => { try { return execFileSync('ps', ['-ax', '-o', 'command']).toString().split('\n').filter(l => l.includes('yt-dlp') && l.includes(userData)); } catch { return []; } };

  let app, M;
  async function launch(urls) {
    app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')),
      args: [DIR, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', ...urls],
      env: localEnv(userData, { SFWB_VIDEOS: videos, SFWB_HELPERS: HELPERS, SFWB_LISTS: U('/none.txt') }) });
    M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow, session, webContents } = electron;
      const main = process.mainModule.require(${JSON.stringify(MAIN)}), video = main.plugins.official('video-downloader');
      const vmod = process.mainModule.require(${JSON.stringify(path.join(DIR, 'video-downloader.js'))}), lib = process.mainModule.require(${JSON.stringify(path.join(DIR, 'lib.js'))});
      const w = main.wins()[0], popupFrame = () => w.bar.webContents.mainFrame.framesInSubtree.find(f => f.url.startsWith('sfwb-plugin://'));
      return (async () => { ${body} })();`), arg);
    await until(() => M('return !!w && w.tabs[0].webContents.getTitle() === "Plain";'), 15000);
  }
  const bar = code => M('return w.bar.webContents.executeJavaScript(arg, true);', code);
  const tab = code => M('return w.wc.executeJavaScript(arg, true);', code);
  // The button's script world (the same as the login script's), out of the page's reach.
  const iso = code => M('return w.wc.executeJavaScriptInIsolatedWorld(1001, [{ code: arg }], true);', code);
  const popup = code => M('const f = popupFrame(); return f ? f.executeJavaScript(arg, true) : null;', code);
  const list = () => M('return video ? video.list() : null;');
  const mouse = (type, x, y) => M('w.wc.sendInputEvent(arg);', { type, x, y, button: 'left', clickCount: 1 });
  const click = async (x, y) => { await mouse('mouseDown', x, y); await mouse('mouseUp', x, y); };
  const shot = async (name, view = 'w.bar') => {
    if (!shots) return;
    const png = await M(`return (await ${view}.webContents.capturePage()).toPNG().toString('base64');`);
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(png, 'base64'));
  };
  const menuText = () => iso('[...__sfwbVideo.root.getElementById("m").children].map(e => e.textContent).join("|")');
  /** Loads a page in the tab, waits for its video to play, points at it and clicks the button. */
  async function openMenu(page) {
    await M('w.wc.loadURL(arg);', U(page));
    ok(await until(() => tab('!v.paused && v.currentTime > 0.2')), `${page}: the video plays`);
    await mouse('mouseMove', 340, 240);
    await mouse('mouseMove', 342, 242);
    ok(await until(() => iso('!!__sfwbVideo.root && __sfwbVideo.root.host.isConnected && __sfwbVideo.root.host.style.display === "block"')), `${page}: pointing at it shows the button`);
    const r = await iso('JSON.stringify(__sfwbVideo.root.getElementById("b").getBoundingClientRect())').then(JSON.parse);
    ok(Math.abs(r.right - 650) < 4 && Math.abs(r.top - 70) < 4, `in the video's top-right corner: ${r.right}, ${r.top}`);
    await click(r.left + r.width / 2, r.top + r.height / 2);
  }
  const choose = label => iso(`[...__sfwbVideo.root.querySelectorAll(".o")].find(b => b.textContent === ${JSON.stringify(label)}).click()`);
  const options = () => until(async () => { const t = await menuText(); return t && !/Finding/.test(t) ? t : null; }, 30000);

  try {
    await launch([U('/plain.html')]);
    await M('w.showBar();');
    const helpersRoot = path.join(userData, 'helpers', 'video'), dir = path.join(helpersRoot, H.version);
    const leftovers = () => fs.existsSync(helpersRoot) ? fs.readdirSync(helpersRoot).filter(d => d.startsWith('.download-')) : [];
    const blobs = from => requests.slice(from).filter(r => /\/blob\//.test(r.url));
    ok(await M('return video === null && !main.plugins.enabled("video-downloader");') && !fs.existsSync(helpersRoot), 'off by default, nothing of it downloaded');
    ok(!(await bar('!!document.querySelector(".plug[data-id=video-downloader]")')), 'no icon in the toolbar');
    // Turned on from the Plugins page, with an archive changed on the way: refused and deleted.
    await M('lib.VIDEO_HELPERS.base = arg.base; lib.VIDEO_HELPERS.platforms[arg.p].ffmpeg.file = "bad-ffmpeg.tar.gz";', { base: U('/release/'), p: lib.videoPlatform(process.platform, process.arch) });
    await M('w.showPage("plugins");');
    const plugPage = code => M('return w.wc.executeJavaScript(arg, true);', code);
    const card = '[...document.querySelectorAll(".card")].find(c => c.dataset.id === "video-downloader")';
    ok(await until(() => plugPage(`${card}.querySelector(".desc").textContent.includes("yt-dlp (Unlicense) and FFmpeg (LGPL)")`)), 'the Plugins page says what it downloads and under which licences');
    const pageRow = () => plugPage(`(r => r ? r.querySelector("p").textContent + "|" + (r.querySelector("button")?.textContent || "") : "none")(${card}.querySelector(".setup"))`);
    let n = requests.length;
    await plugPage(`${card}.querySelector(".on").click()`);
    const CHECKSUM = "The download didn't match its checksum, so it was deleted. Try again later.";
    ok(await until(async () => await pageRow() === CHECKSUM + '|Try Again', 30000), 'an archive that does not match its checksum fails, with Try Again: ' + await pageRow());
    ok(blobs(n).length === 2 && !leftovers().length && !fs.existsSync(dir), 'both were fetched (through the redirect), and nothing of them is kept');
    ok(await M('return main.plugins.official("video-downloader") === null;'), "it isn't active");
    await M('w.select(0); w.wc.reload();');
    await until(() => tab('!v.paused'));
    ok(await iso('typeof window.__sfwbVideo') === 'undefined', 'pages get no button');
    ok(await until(() => bar('!!document.querySelector(".plug[data-id=video-downloader]")')), 'its icon is in the toolbar');
    await bar('document.querySelector(".plug[data-id=video-downloader]").click()');
    ok(await until(() => popup(`!document.getElementById("setup").hidden && document.getElementById("lists").hidden && document.getElementById("setupText").textContent === ${JSON.stringify(CHECKSUM)} && !document.getElementById("setupRetry").hidden`)),
      'the popup shows it too, instead of the library');
    await bar('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
    // Try Again on the Plugins page, slowly: progress with the size, then Cancel in the popup.
    await M('lib.VIDEO_HELPERS.base = arg.base; lib.VIDEO_HELPERS.platforms[arg.p].ffmpeg.file = arg.file;', { base: U('/slow/release/'), p: lib.videoPlatform(process.platform, process.arch), file: PINS.ffmpeg.file });
    const totalMB = ((PINS['yt-dlp'].size + PINS.ffmpeg.size) / 1048576).toFixed(1) + ' MB';
    await M('w.showPage("plugins");');
    await until(() => pageRow().then(r => r.endsWith('|Try Again')));
    n = requests.length;
    await plugPage(`${card}.querySelector(".setup button").click()`);
    ok(await until(async () => new RegExp(`^Downloading yt-dlp and FFmpeg: [1-9][\\d.]* MB of ${totalMB.replace('.', '\\.')}\\|Cancel$`).test(await pageRow())
      && await plugPage(`${card}.querySelector(".setup progress").value > 0`), 20000), 'Try Again downloads again; the Plugins page shows the size, progress and Cancel: ' + await pageRow());
    await shot('plugins-page', 'w.tab');
    await M('w.select(0);');
    await bar('document.querySelector(".plug[data-id=video-downloader]").click()');
    ok(await until(() => popup('/^Downloading yt-dlp and FFmpeg: /.test(document.getElementById("setupText").textContent) && document.getElementById("setupBar").value > 0 && !document.getElementById("setupCancel").hidden')),
      'so does the popup: ' + await popup('document.getElementById("setupText").textContent'));
    await shot('setup-popup');
    await popup('document.getElementById("setupCancel").click()');
    ok(await until(() => M('return !main.plugins.enabled("video-downloader");')), 'Cancel stops it and turns the plugin back off');
    ok(await until(() => !leftovers().length) && !fs.existsSync(dir), 'and deletes what it fetched');
    ok(await until(() => sent.some(s => s.file === PINS['yt-dlp'].file && s.bytes < PINS['yt-dlp'].size)), 'the transfer stopped part way: ' + JSON.stringify(sent));
    ok(await until(async () => !(await bar('!!document.querySelector(".plug[data-id=video-downloader]")'))), 'its icon leaves the toolbar');
    // The VPN on but down: it waits, fetching nothing; off again, it downloads, checks and installs them.
    await M('lib.VIDEO_HELPERS.base = arg;', U('/release/'));
    await bar('sfwb.invoke("set", "vpn", "warp")');
    await sleep(500);
    n = requests.length;
    await M('main.plugins.setEnabled("video-downloader", true);');
    ok(await until(async () => (await M('return vmod.setup();')).text === `Waiting for the VPN to connect: the download (${totalMB}) starts when it is up.`), 'with the VPN on but down it waits: ' + (await M('return vmod.setup();')).text);
    await sleep(1500);
    ok(requests.length === n, 'and fetches nothing, not even directly');
    await bar('sfwb.invoke("set", "vpn", "off")');
    ok(await until(() => M('return main.plugins.official("video-downloader") !== null;'), 60000), 'with the VPN off it downloads, checks and installs them, and the plugin is active');
    ok(blobs(n).length === 2, 'each archive once');
    ok(['yt-dlp-LICENSE.txt', 'ffmpeg-LICENSE.txt', 'ffmpeg-SOURCE.txt', PINS['yt-dlp'].exe, PINS.ffmpeg.exe].every(f => fs.existsSync(path.join(dir, f))) && !leftovers().length,
      'into userData/helpers/video/<version>, with their licences, nothing else left');
    ok(/^2026\.12\.12/.test(execFileSync(path.join(dir, PINS['yt-dlp'].exe), ['--version']).toString()), 'yt-dlp runs from there');
    await M('w.wc.reload();');
    await until(() => tab('!v.paused'));
    ok(await until(() => bar('!!document.querySelector("#plugIcons .plug[data-id=video-downloader] i")')), 'the Video Downloader icon is in the toolbar');
    ok(await tab('typeof window.__sfwbVideo === "undefined" && !window.webkit && !document.querySelector("sfwb-video")'), 'the page itself sees nothing of the button script');

    // A plain <video src> file: the menu offers it, and it's saved byte for byte.
    await openMenu('/plain.html');
    ok(await tab('!document.querySelector("sfwb-video") || !document.querySelector("sfwb-video").shadowRoot'), 'the button is in a closed shadow root');
    ok(await options() === 'Best quality', 'a plain video file: one choice, ' + await menuText());
    ok(await tab('!v.paused'), 'clicking the button left the video playing');
    await shot('menu', 'w.tab');
    await choose('Best quality');
    ok(await until(async () => /Saving/.test(await menuText())), 'choosing starts it: ' + await menuText());
    ok(await until(async () => (await list())?.videos.length === 1, 30000), 'it is saved in the library');
    const v1 = (await list()).videos[0];
    const v1file = readJSON('videos.json')[0].file;
    ok(/^Plain/.test(v1.title) && v1.site === '127.0.0.1' && path.dirname(v1file) === path.join(videos, 'SFW Browser'), `with its title and site, in Videos/SFW Browser: ${v1.title}, ${v1.site}, ${v1file}`);
    ok(sha(v1file) === sha(path.join(MEDIA, 'test.mp4')), 'byte for byte');
    ok(requests.some(r => r.url === '/media/test.mp4' && !/Electron/.test(r.ua) && /Chrome\//.test(r.ua)), "yt-dlp asked with the browser's user agent");
    ok(!fs.existsSync(path.join(videos, 'SFW Browser', '.partial')) || !fs.readdirSync(path.join(videos, 'SFW Browser', '.partial')).length, 'nothing left in the partial folder');

    // An HLS stream with two renditions: the menu lists them, and 180p is saved at 180p.
    await openMenu('/hls.html');
    ok(await options() === 'Best (360p)|360p|180p', 'an HLS stream: its qualities from yt-dlp, ' + await menuText());
    await choose('180p');
    ok(await until(async () => (await list())?.videos.length === 2, 40000), 'the chosen quality is saved');
    const hlsFile = readJSON('videos.json')[1].file;
    let probe = '';
    try { execFileSync(FFMPEG, ['-hide_banner', '-i', hlsFile], { stdio: 'pipe' }); } catch (e) { probe = String(e.stderr); }
    ok(/Video: h264.*320x180/.test(probe) && /Audio: aac/.test(probe) && hlsFile.endsWith('.mp4'), 'as an MP4 at 320x180 with its sound');

    // The popup: progress, pause, resume, cancel.
    await openMenu('/slow.html');
    await options();
    await choose('360p');
    await bar('document.querySelector(".plug[data-id=video-downloader]").click()');
    ok(await until(() => popup('!!document.querySelector("li.job[data-state=active] progress")'), 20000), 'the popup shows the download with a progress bar');
    ok(await until(async () => /^360p, \d+% of [\d.]+ KB, [\d.]+ [KM]?B\/s$/.test(await popup('document.querySelector("li.job .meta").textContent')), 20000),
      'with quality, share, size and speed: ' + await popup('document.querySelector("li.job .meta").textContent'));
    await shot('popup');
    await popup('document.querySelector("li.job button[data-kind=pause]").click()');
    ok(await until(async () => (await list()).jobs[0]?.state === 'paused' && !ytdlpRunning().length), 'pause from the popup stops yt-dlp');
    const at = requests.length;
    await sleep(1500);
    ok(requests.length === at, 'nothing is fetched while paused');
    await popup('document.querySelector("li.job button[data-kind=resume]").click()');
    ok(await until(async () => (await list()).jobs[0]?.state === 'active' && ytdlpRunning().length === 1), 'resume from the popup');
    await until(() => requests.length > at + 1);
    await popup('document.querySelector("li.job button[data-kind=cancel]").click()');
    ok(await until(async () => !(await list()).jobs.length && !ytdlpRunning().length), 'cancel removes it and stops yt-dlp');
    ok(await until(() => !fs.existsSync(path.join(videos, 'SFW Browser', '.partial')) || !fs.readdirSync(path.join(videos, 'SFW Browser', '.partial')).length), 'and its parts');

    // The library: newest first, plays offline in a tab, deletes.
    ok(await until(() => popup('/^HLS test.*\\|Plain/.test([...document.querySelectorAll("li.video .name")].map(n => n.textContent).join("|"))')),
      'the popup lists the saved videos, newest first: ' + await popup('[...document.querySelectorAll("li.video .name")].map(n => n.textContent).join("|")'));
    ok(/^127\.0\.0\.1, 3\d\d\.\d KB$/.test(await popup('document.querySelector("li.video .meta").textContent')), 'with site and size: ' + await popup('document.querySelector("li.video .meta").textContent'));
    const before = requests.length;
    await popup(`document.querySelector('li.video[data-id="${v1.id}"] button[data-kind=play]').click()`);
    ok(await until(() => M('return w.wc.getURL();').then(u => u === `sfwb://offline/${v1.id}`)), 'Play opens it in a tab at sfwb://offline/<id>');
    await until(() => tab('!!document.querySelector("video")'), 5000);
    await tab('document.querySelector("video").muted = true');
    ok(await until(() => tab('{ const o = document.querySelector("video"); o.currentTime > 0.3 && Math.abs(o.duration - 4) < 0.2 }')), 'where it plays from the disk: '
      + await tab('{ const o = document.querySelector("video"); JSON.stringify({ t: o.currentTime, d: o.duration, e: o.error && o.error.code, p: o.paused }) }'));
    ok(await tab('document.querySelector("video").currentTime = 3.5; new Promise(r => document.querySelector("video").addEventListener("seeked", () => r(true), { once: true }))'), 'and seeks');
    ok(requests.length === before, 'without the network');
    ok(await tab('document.title') === v1.title, 'titled after the video');
    await M('w.showBar();');
    if (await bar('plugPanel.hidden')) await bar('document.querySelector(".plug[data-id=video-downloader]").click()');
    await until(() => popup('!!document.querySelector("li.video")'));
    await popup(`document.querySelector('li.video[data-id="${v1.id}"] button[data-kind=delete]').click()`);
    await sleep(300);
    ok(fs.existsSync(v1file) && await popup('!!document.querySelector("button[data-armed]")'), 'Delete asks for a second click');
    await popup(`document.querySelector('li.video[data-id="${v1.id}"] button[data-kind=delete]').click()`);
    ok(await until(async () => !fs.existsSync(v1file) && (await list()).videos.length === 1), 'and then deletes the file');
    await bar('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
    await M('w.select(0);');

    // Protected videos: refused, without asking yt-dlp.
    n = requests.length;
    await openMenu('/eme.html');
    ok(await until(async () => await menuText() === PROTECTED), 'a video using Encrypted Media Extensions: ' + await menuText());
    await sleep(1000);
    ok(!ytdlpRunning().length && requests.slice(n).filter(r => r.url === '/eme.html').length === 1, 'yt-dlp is never asked: only the browser fetched the page');
    const page = (url, src = '') => M('return video.page({ url: arg.url }, w.wc, { op: "probe", src: arg.src });', { url, src });
    ok((await page(U('/drm-hls.html')))?.protected === true, 'a stream yt-dlp reports as DRM is refused');
    n = requests.length;
    ok((await page('https://www.netflix.com/watch/1'))?.protected === true && requests.length === n, 'a known DRM site is refused at once');
    ok(await M('return video.page({ url: "sfwb://plugins" }, w.wc, { op: "probe" }).then(() => "no", e => e.message);') === 'refused', "the browser's own pages can't ask");

    // The VPN on but down: nothing starts, nothing leaves; off again, the download goes on.
    await openMenu('/plain.html');
    await options();
    await tab('v.removeAttribute("src"); v.load()');   // the page's own video stops fetching
    await bar('sfwb.invoke("set", "vpn", "warp")');
    await sleep(500);
    n = requests.length;
    await choose('Best quality');
    ok(await until(async () => (await list()).jobs[0]?.state === 'held'), 'with the VPN on but down, a new download is held');
    ok((await list()).status === 'Waiting for the VPN to connect: downloads start when it is up.', 'the popup says why');
    ok((await page(U('/hls.html')))?.error === 'Waiting for the VPN to connect: downloads start when it is up.', 'and the button finds nothing meanwhile');
    await sleep(1500);
    ok(requests.length === n && !ytdlpRunning().length, 'nothing is fetched, not even directly');
    await bar('sfwb.invoke("set", "vpn", "off")');
    ok(await until(async () => (await list()).videos.length === 2 && !(await list()).jobs.length, 30000), 'with the VPN off it goes on and is saved: ' + JSON.stringify((await list()).jobs));

    // A playlist only a player may fetch, on a page whose HTML names no video: found, saved, and named after the page.
    await M('w.wc.loadURL(arg);', U('/player.html'));
    await until(() => tab('document.title === "Show: 11/12" && !!v.src'));
    const own = await page(U('/player.html'), U('/media/hls/master.txt'));
    ok(own?.options?.map(o => o.label).join('|') === 'Best (360p)|360p|180p', "a playlist refused to page visits is asked for as a player does: " + JSON.stringify(own));
    await M('return video.page({ url: arg.url }, w.wc, { op: "get", token: arg.token, key: "180" });', { url: U('/player.html'), token: own?.token });
    ok(await until(async () => (await list()).videos.length === 3 && !(await list()).jobs.length, 40000), 'and saved: ' + JSON.stringify((await list()).jobs));
    const ownFile = readJSON('videos.json').at(-1).file;
    ok(path.basename(ownFile) === 'Show 11 12.mp4' && fs.statSync(ownFile).size > 10000, 'named after the page: ' + ownFile);
    await openMenu('/plain.html');

    // Turned off: the button leaves the page, new pages get none, and nothing of it runs.
    await M('main.plugins.setEnabled("video-downloader", false);');
    ok(await until(() => iso('!document.querySelector("sfwb-video")')), 'turned off, the button leaves the open page');
    ok(await until(async () => !(await bar('!!document.querySelector(".plug[data-id=video-downloader]")'))), 'its icon leaves the toolbar');
    ok(readJSON('plugins.json')['video-downloader'].enabled === false, 'saved in plugins.json');
    await M('w.wc.reload();');
    await until(() => tab('!v.paused'));
    ok(await iso('typeof window.__sfwbVideo') === 'undefined', 'a page loaded now gets no button script');
    ok((await M('return w.wc.executeJavaScriptInIsolatedWorld(1001, [{ code: "window.webkit && window.webkit.messageHandlers.sfwbVideo ? 1 : 0" }], true);')) === 0, 'nor the message handler');
    ok(await until(() => !ytdlpRunning().length, 3000), 'no yt-dlp runs, not even a lookup that was under way');
    n = requests.length;
    await M('w.wc.loadURL(arg);', U('/csp.html'));
    await until(() => tab('document.title === "Strict" && !document.querySelector("video").paused'));
    const shown = () => iso('window.__sfwbVideo ? (__sfwbVideo.at(340, 240), !!__sfwbVideo.root?.host.isConnected && __sfwbVideo.root.host.style.display === "block") : false');
    await M('main.plugins.setEnabled("video-downloader", true);');
    ok(await until(shown), 'turned on again, a page already open gets the button');
    ok(await iso('getComputedStyle(__sfwbVideo.root.getElementById("b")).width') === '34px', 'drawn as it should where the page forbids inline styles');
    ok((await iso('(window.webkit?.messageHandlers?.sfwbVideo || window.__sfwbVideoHost).postMessage({ op: "probe", src: "" })'))?.options?.length > 0, 'and it can ask the browser');
    await M('main.plugins.setEnabled("video-downloader", false);');
    await until(() => iso('!document.querySelector("sfwb-video")'));
    await M('main.plugins.setEnabled("video-downloader", true);');
    ok(await until(shown), 'off and on again without loading the page: it comes back');
    await iso('__sfwbVideo.off(); __sfwbVideo.on()');
    ok(await iso('!document.querySelector("sfwb-video")'), "a silent video doesn't bring it up by itself");
    await tab('document.querySelector("video").muted = false');
    ok(await until(() => iso('document.querySelector("sfwb-video")?.style.display === "block"')), 'one with sound does, with no pointer over it');
    await M('w.wc.loadURL(arg);', U('/plain.html'));
    ok(await until(async () => await iso('typeof window.__sfwbVideo') === 'object') && !blobs(n).length, 'turned on again, pages get it back at once, with no download');
  } catch (e) {
    ok(false, 'threw: ' + (e.stack || e));
  } finally {
    await app?.close().catch(() => {});
    server.close();
    server.closeAllConnections();
    for (const d of [userData, videos, HELPERS, MEDIA]) fs.rmSync(d, { recursive: true, force: true });
    console.log(fails ? `${fails} failed` : 'all passed');
    process.exit(fails ? 1 : 0);
  }
})();
