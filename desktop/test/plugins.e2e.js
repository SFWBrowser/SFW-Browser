// Plugins end to end, offline: the toolbar icon and its popup (the morph, progress, Escape, panic, Reduce Motion), Fast
// Downloads (split into parts, the page's cookies, referrer and user agent passed on, pause, resume and cancel from the
// popup and the Downloads page, resuming after the app restarts), the Plugins page (settings saved, the torrent warning,
// "Show only enabled", turning the plugin off hands downloads back to the built-in downloader and stops aria2), and
// "Hide from screen sharing and recordings" on every window.
// Run: npm run test:plugins   (PLAYWRIGHT=<path to the playwright package> if it isn't installed here; needs aria2c in
// helpers/<platform>/, from npm run helpers). SHOTS=<folder> keeps screenshots of the test's own windows.
// Network: only 127.0.0.1, served by this test; every other host fails to resolve. The VPN is off.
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
const ARIA2C = path.join(DIR, 'helpers', { win32: 'win', darwin: 'mac' }[process.platform] || process.platform, process.platform === 'win32' ? 'aria2c.exe' : 'aria2c');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}

// A large file, served with Range support and slowly (so there's time to pause it), and the requests it gets.
const SIZE = 24 * 1024 * 1024;
const DATA = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++) DATA[i] = (i * 31 + (i >> 9)) & 255;
const SUM = crypto.createHash('sha256').update(DATA).digest('hex');
let delay = 120, served = 0, open = 0, maxOpen = 0;
const requests = [];
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/page.html') {
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sid=signed-in; Path=/' });
    return res.end('<!doctype html><title>Files</title><a id="big" href="/big.bin">big</a> <a id="other" href="/other.bin">other</a> <a id="small" href="/small.bin">small</a> <a id="paused" href="/paused.bin">paused</a>');
  }
  if (!['/big.bin', '/other.bin', '/small.bin', '/paused.bin'].includes(u)) { res.writeHead(404); return res.end(); }
  requests.push({ url: u, range: req.headers.range || '', cookie: req.headers.cookie || '', referer: req.headers.referer || '', ua: req.headers['user-agent'] || '' });
  const size = u === '/small.bin' ? 300000 : SIZE;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const start = m ? Number(m[1]) : 0, end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  res.writeHead(m ? 206 : 200, { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
    'content-disposition': `attachment; filename="${u.slice(1)}"`, ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
  open++; maxOpen = Math.max(maxOpen, open);
  res.on('close', () => open--);
  let pos = start;
  const tick = () => {
    if (res.destroyed) return;
    if (pos > end) return res.end();
    const n = Math.min(64 * 1024, end + 1 - pos);
    res.write(DATA.subarray(pos, pos + n));
    served += n; pos += n;
    setTimeout(tick, delay);
  };
  tick();
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const PORT = server.address().port, U = p => `http://127.0.0.1:${PORT}${p}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-plugins-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-downloads-'));
  const shots = process.env.SHOTS;
  // Only aria2c: with the VPN turned on, it then fails at once (no wireproxy) without contacting anything.
  const HELPERS = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-helpers-'));
  fs.copyFileSync(ARIA2C, path.join(HELPERS, path.basename(ARIA2C)));
  fs.chmodSync(path.join(HELPERS, path.basename(ARIA2C)), 0o755);
  const readJSON = n => JSON.parse(fs.readFileSync(path.join(userData, n), 'utf8'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, panicShortcut: 'Alt+Shift+Z',
    vpn: 'off', dns: 'system', adblock: false }));
  fs.writeFileSync(path.join(userData, 'plugins.json'), JSON.stringify({ 'video-plus': { enabled: false } }));   // on by default; it has its own test (plus.e2e.js)
  const aria2Running = () => { try { return execFileSync('ps', ['-ax', '-o', 'command']).toString().split('\n').filter(l => l.includes('aria2c') && l.includes(userData)); } catch { return []; } };

  let app, M;
  async function launch(urls = [U('/page.html')]) {
    app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')),
      args: [DIR, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', ...urls],
      env: localEnv(userData, { SFWB_DOWNLOADS: downloads, SFWB_HELPERS: HELPERS, SFWB_LISTS: U('/none.txt') }) });
    M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow, session, webContents } = electron;
      const main = process.mainModule.require(${JSON.stringify(MAIN)}), fast = main.plugins.official('fast-downloads');
      const w = main.wins()[0], page = name => BrowserWindow.getAllWindows().find(b => b.webContents.getURL().startsWith('sfwb://' + name));
      const popupFrame = () => w.bar.webContents.mainFrame.framesInSubtree.find(f => f.url.startsWith('sfwb-plugin://'));
      return (async () => { ${body} })();`), arg);
    await until(() => M('return !!w && w.tabs[0].webContents.getTitle() === "Files";'), 15000);
  }
  const bar = code => M('return w.bar.webContents.executeJavaScript(arg, true);', code);
  const tab = (code, i = 0) => M(`return w.tabs[${i}].webContents.executeJavaScript(arg, true);`, code);
  const popup = code => M('const f = popupFrame(); return f ? f.executeJavaScript(arg, true) : null;', code);
  const list = () => M('return fast ? fast.list().downloads : null;');
  const item = async name => (await list())?.find(d => d.name === name);
  const shot = async (name, view = 'w.bar') => {
    if (!shots) return;
    const png = await M(`return (await ${view}.webContents.capturePage()).toPNG().toString('base64');`);
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(png, 'base64'));
  };

  try {
    await launch();

    // The toolbar shows the plugin's icon next to the shield.
    await M('w.showBar();');
    ok(await until(() => bar('!!document.querySelector("#shield + #plugIcons .plug[data-id=fast-downloads] i")')), 'the Fast Downloads icon is in the toolbar, after the shield');
    ok(await until(async () => (await aria2Running()).some(l => l.includes('--rpc-listen-all=false') && l.includes('--rpc-secret='))), 'aria2c runs with RPC on 127.0.0.1 only and a secret');
    const rpcPort = Number(/--rpc-listen-port=(\d+)/.exec(aria2Running()[0] || '')?.[1]);
    await until(() => fetch(`http://127.0.0.1:${rpcPort}/jsonrpc`).then(() => true, () => false));   // listening
    const anon = await fetch(`http://127.0.0.1:${rpcPort}/jsonrpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'aria2.tellActive', params: [] }) }).then(r => r.json()).catch(() => null);
    ok(rpcPort > 1024 && anon?.error, `its RPC (port ${rpcPort}) refuses calls without the secret: ${anon?.error?.message}`);

    // A download goes to aria2, in parts, with the page's cookie, referrer and user agent.
    await tab('document.getElementById("big").click()');
    ok(await until(async () => (await item('big.bin'))?.state === 'active'), 'a download is handed to aria2');
    ok(await until(() => requests.filter(r => r.url === '/big.bin' && r.range).length >= 4 && maxOpen >= 4), `split into parts: ${requests.filter(r => r.range).length} range requests, ${maxOpen} at once`);
    const r0 = requests.find(r => r.url === '/big.bin' && r.range);
    ok(r0 && r0.cookie.includes('sid=signed-in'), 'the page\'s cookie goes with it: ' + r0?.cookie);
    ok(r0 && r0.referer === U('/page.html'), 'and the referrer: ' + r0?.referer);
    ok(r0 && /Chrome\//.test(r0.ua) && !/Electron/.test(r0.ua), 'and the browser\'s user agent');
    ok(await M('return w.tabs.length;') === 1 && !fs.existsSync(path.join(downloads, 'big (1).bin')), 'the built-in downloader stays out of it');

    // The popup grows out of the icon and shows the progress.
    await bar('document.querySelector(".plug").click()');
    ok(await bar('getComputedStyle(plugPanel).animationName') === 'morph' && !(await bar('plugPanel.hidden')), 'the popup opens with the morph animation');
    ok(await until(async () => Number(await popup('document.querySelector("li[data-state=active] progress")?.value')) > 0), 'the popup shows the download\'s progress');
    ok(await until(async () => /of 24\.0 MB, [\d.]+ [KM]B\/s/.test(await popup('document.querySelector("li .meta").textContent'))), 'with size and speed: ' + await popup('document.querySelector("li .meta").textContent'));
    ok(await popup('typeof sfwb.invoke === "undefined" && typeof sfwb.call === "function" && typeof require === "undefined"'), 'the popup has only the plugin API (no browser API, no Node)');
    ok(await popup('fetch("http://127.0.0.1:' + PORT + '/page.html").then(() => false, () => true)'), 'and can\'t connect anywhere');
    ok(/8 parts per download/.test(await popup('document.querySelector("footer").textContent')), 'it reads its settings through sfwb.settings');
    ok(await popup('sfwb.storage.set("seen", { n: 1 }).then(() => sfwb.storage.get("seen")).then(v => v.n === 1)'), 'and keeps its own storage');
    await shot('popup');

    // Pause and resume from the popup.
    await popup('document.querySelector("li[data-state=active] button[data-kind=pause]").click()');
    ok(await until(async () => (await item('big.bin'))?.state === 'paused'), 'pause from the popup');
    await sleep(600);
    const before = served; await sleep(1500);
    ok(served - before < 600000, `nothing more comes while paused (${served - before} bytes)`);
    await popup('document.querySelector("li[data-state=paused] button[data-kind=resume]").click()');
    ok(await until(async () => (await item('big.bin'))?.state === 'active'), 'resume from the popup');

    // Escape closes the popup; so does panic.
    await popup('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    ok(await until(() => bar('plugPanel.hidden')), 'Escape in the popup closes it');
    await bar('document.querySelector(".plug").click()');
    await until(() => bar('!plugPanel.hidden'));
    await M('main.togglePanic();');
    ok(await until(() => bar('plugPanel.hidden')), 'panic closes the popup');
    await M('main.togglePanic();');
    ok((await item('big.bin'))?.state === 'active', 'and the download goes on');

    // Reduce Motion: no morph.
    await M('w.showBar();');
    const barPage = app.windows().find(p => p.url().startsWith('sfwb://bar'));
    await barPage.emulateMedia({ reducedMotion: 'reduce' });
    await bar('document.querySelector(".plug").click()');
    ok(await bar('getComputedStyle(plugPanel).animationName') === 'none', 'with Reduce Motion the popup opens without the morph');
    await barPage.emulateMedia({ reducedMotion: 'no-preference' });
    await bar('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');

    // The Downloads page: pause and resume there too.
    await M('w.showPage("downloads");');
    const dl = code => M('return w.wc.executeJavaScript(arg, true);', code);
    ok(await until(() => dl('!!document.querySelector("[data-key^=f] button[data-act=pause]")')), 'the Downloads page lists the aria2 download with Pause');
    ok(await until(async () => /^\d+%, [\d.]+ [KM]B\/s$/.test(await dl('document.querySelector("[data-key^=f] .s").textContent'))), 'with progress and speed: ' + await dl('document.querySelector("[data-key^=f] .s").textContent'));
    await dl('document.querySelector("[data-key^=f] button[data-act=pause]").click()');
    ok(await until(async () => (await item('big.bin'))?.state === 'paused'), 'pause from the Downloads page');
    ok(await until(() => dl('document.querySelector("[data-key^=f] .s").textContent === "Paused"')), 'it says Paused');
    await dl('document.querySelector("[data-key^=f] button[data-act=resume]").click()');
    ok(await until(async () => (await item('big.bin'))?.state === 'active'), 'resume from the Downloads page');
    await shot('downloads', 'w.tab');

    // Cancel: gone from the list, and its partial file with it.
    await M('w.select(0);');
    await tab('document.getElementById("other").click()');
    ok(await until(async () => (await item('other.bin'))?.state === 'active'), 'a second download starts');
    await until(() => fs.existsSync(path.join(downloads, 'other.bin')));
    await M('w.showBar();');
    await bar('document.querySelector(".plug").click()');
    await until(() => popup('!!document.querySelector("li[data-state=active] button[data-kind=cancel]")'));
    await popup('[...document.querySelectorAll("li")].find(l => l.querySelector(".name").textContent === "other.bin").querySelector("button[data-kind=cancel]").click()');
    ok(await until(async () => !(await item('other.bin'))), 'cancel from the popup removes it');
    ok(await until(() => !fs.existsSync(path.join(downloads, 'other.bin')) && !fs.existsSync(path.join(downloads, 'other.bin.aria2'))), 'and its partial file');
    await bar('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');

    // A download the user paused, to see that it stays paused through a restart.
    await M('w.select(0);');
    await tab('document.getElementById("paused").click()');
    await until(async () => (await item('paused.bin'))?.done > 0);
    await M('await fast.calls.pause({ id: fast.list().downloads.find(d => d.name === "paused.bin").id });');
    ok(await until(async () => (await item('paused.bin'))?.state === 'paused'), 'a second download is paused by the user');

    // Restart the app mid-download: it carries on where it stopped.
    const doneBefore = (await item('big.bin'))?.done;
    ok(doneBefore > 0 && doneBefore < SIZE, `part of the file is in (${doneBefore} of ${SIZE} bytes)`);
    await app.close();
    await until(() => aria2Running().length === 0, 8000);
    ok(aria2Running().length === 0, 'aria2c exits with the app');
    // aria2 copies its global options, the VPN's proxy among them, into each download in its session; the proxy's port is
    // different after a restart. A stale one here must not be used.
    const sessionFile = path.join(userData, 'aria2.session');
    const session = fs.readFileSync(sessionFile, 'utf8');
    ok((session.match(/^ gid=/gm) || []).length === 2, 'the session file holds both unfinished downloads');
    fs.writeFileSync(sessionFile, session.replace(/^( gid=.*)$/gm, '$1\n all-proxy=http://127.0.0.1:9/\n max-tries=1'));
    const servedBefore = served, requestsBefore = requests.length;
    delay = 0;
    await launch([]);
    ok(await until(async () => (await item('big.bin'))?.state === 'complete', 30000), 'after a restart the download resumes and finishes, without the stale proxy');
    ok(!/all-proxy|max-tries/.test(fs.readFileSync(sessionFile, 'utf8')), 'the stale proxy and retry options are gone from the session');
    ok((await item('paused.bin'))?.state === 'paused' && !requests.slice(requestsBefore).some(r => r.url === '/paused.bin'), 'the download the user paused stays paused');
    ok(served - servedBefore < SIZE - doneBefore / 2, `resumed, not started over (${served - servedBefore} bytes after the restart)`);
    const got = fs.existsSync(path.join(downloads, 'big.bin')) && crypto.createHash('sha256').update(fs.readFileSync(path.join(downloads, 'big.bin'))).digest('hex');
    ok(got === SUM, 'the file is complete and correct');
    ok(!fs.existsSync(path.join(downloads, 'big.bin.aria2')), 'and aria2\'s control file is gone');

    // The VPN turned on but not connected: aria2 stops and downloads wait; turned off, they go on.
    delay = 120;
    await M('main.wins()[0].select(0);');
    await tab('document.getElementById("other").click()');
    ok(await until(async () => (await item('other.bin'))?.state === 'active'), 'another download is going');
    await bar('sfwb.invoke("set", "vpn", "warp")');
    ok(await until(async () => (await item('other.bin'))?.state === 'held' && aria2Running().length === 0), 'with the VPN on but down, aria2 stops and the download is held');
    ok((await M('return fast.list().status;')) === 'Downloads wait until the VPN connects.', 'the popup says why: ' + await M('return fast.list().status;'));
    await sleep(500);
    const heldAt = served; await sleep(1500);
    ok(served === heldAt, 'nothing is fetched while held, not even directly');
    // Restarted while held: still held, and told apart from the one the user paused.
    await app.close();
    await until(() => aria2Running().length === 0, 8000);
    await launch([]);
    await sleep(1000);
    ok((await item('other.bin'))?.state === 'held' && aria2Running().length === 0, 'after a restart with the VPN still down, it is still held');
    ok((await item('paused.bin'))?.state === 'paused', 'and the paused one is still paused');
    const requestsHeld = requests.length;
    await bar('sfwb.invoke("set", "vpn", "off")');
    delay = 0;
    ok(await until(async () => (await item('other.bin'))?.state === 'complete', 30000), 'with the VPN off, the held download goes on and finishes');
    await sleep(1500);
    ok((await item('paused.bin'))?.state === 'paused' && !requests.slice(requestsHeld).some(r => r.url === '/paused.bin'), 'the paused one does not start by itself: ' + (await item('paused.bin'))?.state);
    await M('await fast.calls.cancel({ id: fast.list().downloads.find(d => d.name === "paused.bin").id });');
    ok(await until(async () => !(await item('paused.bin')) && !fs.existsSync(path.join(downloads, 'paused.bin'))), 'cancelling it while paused removes it and its file');

    // The Plugins page: settings saved, the torrent warning, "Show only enabled", turning the plugin off.
    await M('main.wins()[0].showPage("plugins");');
    const pp = code => M('return main.wins()[0].wc.executeJavaScript(arg, true);', code);
    ok(await until(() => pp('!!document.querySelector("[data-id=fast-downloads] h2")')), 'Settings > Plugins shows a card for Fast Downloads');
    ok(await pp('document.querySelector("[data-id=fast-downloads] .ver").textContent') === 'Version 1.0.0'
      && await pp('!!document.querySelector("[data-id=fast-downloads] .badge")') && await pp('document.querySelector("[data-id=fast-downloads] .on").checked'), 'with its version, Official, and switched on');
    await pp('{ const n = document.getElementById("fast-downloads-split"); n.value = 4; n.dispatchEvent(new Event("change")); }');
    ok(await until(() => readJSON('plugins.json')['fast-downloads']?.settings?.split === 4), 'Parts per download is saved in plugins.json');
    await pp('{ const n = document.getElementById("fast-downloads-split"); n.value = 40; n.dispatchEvent(new Event("change")); }');
    ok(await until(() => readJSON('plugins.json')['fast-downloads']?.settings?.split === 16 && pp('document.getElementById("fast-downloads-split").value === "16"')), 'and kept within 1 to 16');
    await pp('document.getElementById("fast-downloads-torrents").click()');
    const warning = await until(() => pp('document.querySelector(".warn p")?.textContent'));
    ok(warning === 'Torrent peers connect directly, not through the VPN, so they see your real address. Many work networks also flag torrent traffic.', 'turning torrents on warns first: ' + warning);
    ok(!(await pp('document.getElementById("fast-downloads-torrents").checked')) && readJSON('plugins.json')['fast-downloads'].settings.torrents === undefined, 'and stays off until confirmed');
    await shot('plugins-warning', 'main.wins()[0].tab');
    await pp('document.querySelector(".warn .yes").click()');
    ok(await until(() => readJSON('plugins.json')['fast-downloads'].settings.torrents === true), 'Turn On Anyway saves it');
    await pp('document.getElementById("fast-downloads-torrents").click()');
    ok(await until(() => readJSON('plugins.json')['fast-downloads'].settings.torrents === false), 'turning it off needs no warning');
    // Magnet links do nothing with torrents off.
    await M('main.wins()[0].select(0);');
    await tab('location.href = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test"');
    await sleep(800);
    ok(!(await item('test')), 'with torrents off a magnet link does nothing');

    await M('main.wins()[0].showPage("plugins");');
    await until(() => pp('!!document.querySelector("[data-id=fast-downloads] .on")'));
    await pp('document.querySelector("[data-id=fast-downloads] .on").click()');
    ok(await until(() => readJSON('plugins.json')['fast-downloads']?.enabled === false), 'switching it off is saved');
    ok(await until(async () => !(await bar('!!document.querySelector(".plug")'))), 'its icon leaves the toolbar');
    ok(await until(() => aria2Running().length === 0, 6000), 'and aria2c stops');
    await pp('document.getElementById("onlyOn").click()');
    ok(await until(() => pp('!document.querySelector("[data-id=fast-downloads]") && !document.getElementById("none").hidden')), '"Show only enabled" hides it');
    await pp('document.getElementById("onlyOn").click()');
    await M('main.wins()[0].select(0);');
    await tab('document.getElementById("small").click()');
    ok(await until(() => M('return fast === null;')), 'Fast Downloads is off');
    ok(await until(() => fs.existsSync(path.join(downloads, 'small.bin')) && fs.statSync(path.join(downloads, 'small.bin')).size === 300000), 'the built-in downloader takes downloads again');
    ok(!requests.some(r => r.url === '/small.bin' && r.range), 'in one piece, not through aria2');
    await M('main.wins()[0].showPage("plugins");');
    await until(() => pp('!!document.querySelector("[data-id=fast-downloads] .on")'));
    await pp('document.querySelector("[data-id=fast-downloads] .on").click()');
    ok(await until(async () => aria2Running().length === 1 && await bar('!!document.querySelector(".plug")')), 'switching it on again brings back aria2 and the icon');

    // A private tab's download: not Fast Downloads', whose saved list would put the tab's cookies on the disk.
    await M('main.wins()[0].newPrivateTab();');
    await M('main.wins()[0].tab.webContents.downloadURL(arg);', U('/small.bin?private'));
    ok(await until(() => { const f = path.join(downloads, 'small (1).bin'); return fs.existsSync(f) && fs.statSync(f).size === 300000; }), "a private tab's download goes to the built-in downloader");
    ok(await M('return !fast.list().downloads.some(d => d.name === "small (1).bin");'), 'and not to Fast Downloads, which is on');
    await M('main.wins()[0].closePrivateTabs();');

    // Hide from screen sharing and recordings: every window, and windows opened later.
    const all = () => M('return BaseWindow.getAllWindows().map(b => b.isContentProtected());');
    ok((await all()).every(p => !p), 'off by default: no window is protected');
    await M('main.wins()[0].showBar();');
    await bar('shield.click()');
    ok(await until(() => bar('!capRow.hidden && !capOn.checked')), 'the shield panel has the switch');
    await bar('capOn.click()');
    ok(await until(async () => (await all()).every(Boolean)), 'turned on there, every window is protected: ' + JSON.stringify(await all()));
    await bar('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
    await M('main.wins()[0].key({ preventDefault() {} }, { type: "keyDown", key: "n", control: true });');   // Ctrl+N: a new window
    await M('main.wins()[0].key({ preventDefault() {} }, { type: "keyDown", key: ",", control: true });');   // Ctrl+,: Settings
    ok(await until(async () => (await all()).length >= 3 && (await all()).every(Boolean)), `and so are windows opened later (${(await all()).length})`);
    ok(await until(() => M('const p = page("settings"); return p && p.webContents.executeJavaScript("document.getElementById(\'hideFromCapture\').checked", true);')), 'Settings shows it on');
    ok(readJSON('settings.json').hideFromCapture === true || await until(() => readJSON('settings.json').hideFromCapture === true), 'and it is saved');
    await M('const p = page("settings"); return p.webContents.executeJavaScript("document.getElementById(\'hideFromCapture\').click()", true);');
    // Not on macOS (27.2), where a window hidden once goes on answering that it is, though it's shared again.
    if (process.platform !== 'darwin') ok(await until(async () => (await all()).every(p => !p)), 'turned off in Settings, no window is protected');
    else ok(await until(() => readJSON('settings.json').hideFromCapture === false), 'turned off in Settings');
  } catch (e) {
    ok(false, 'threw: ' + (e.stack || e));
  } finally {
    await app?.close().catch(() => {});
    server.close();
    server.closeAllConnections();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(downloads, { recursive: true, force: true });
    fs.rmSync(HELPERS, { recursive: true, force: true });
    console.log(fails ? `${fails} failed` : 'all passed');
    process.exit(fails ? 1 : 0);
  }
})();
