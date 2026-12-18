// "Keep subtitles opaque", end to end: the Settings checkbox, the copy window over a page's subtitles (DOM, WebVTT and
// in a frame), where it sits, and when it hides (opacity, tabs, minimize, panic). Local pages only: the profile has the
// VPN, secure DNS and ad blocker off, and every host name but 127.0.0.1 fails to resolve, so nothing leaves this computer.
// Run: npm run test:subs   (PLAYWRIGHT=<path to the playwright package> if it isn't installed here)
// SHOT=<file.png> on macOS also saves a capture of the window, which includes its child windows.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');

const DIR = path.join(__dirname, '..');
const TESTS = path.join(DIR, '..', 'tests');   // subtitles.html and subtitles-inner.html
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  return f();
}

const server = http.createServer((req, res) => {
  const f = path.join(TESTS, path.basename(req.url.split('?')[0]));
  if (!/^subtitles/.test(path.basename(f)) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(fs.readFileSync(f));
});
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-subs-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, vpn: 'off', dns: 'system',
  adblock: false, minOpacity: 0.3, opacity: 0.4, panicAction: 'minimize' }));
const netlog = path.join(userData, 'net.json');
let app;

// In the main process. The browser window is the BaseWindow; the copy is the BrowserWindow showing sfwb://subs.
const M = body => app.evaluate(new Function('electron', `const { BaseWindow, BrowserWindow } = electron;
  const win = BaseWindow.getAllWindows().find(w => !(w instanceof BrowserWindow)), tab = win.contentView.children[0].webContents;
  const subs = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('sfwb://subs'));
  const main = process.mainModule.require(${JSON.stringify(path.join(DIR, 'main.js'))});
  return (async () => { ${body} })();`));
const shown = () => M('return !!subs && subs.isVisible();');
const texts = () => M('return subs.webContents.executeJavaScript(`[...document.querySelectorAll(".t")].map(t => t.textContent)`);');

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = `http://127.0.0.1:${server.address().port}/subtitles.html`;
  app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--log-net-log=${netlog}`,
      '--disable-backgrounding-occluded-windows', DIR, page],
    env: localEnv(userData, { SFWB_LISTS: `http://127.0.0.1:${server.address().port}/none.txt` }) });
  await until(() => M('return tab.getURL() === ' + JSON.stringify(page) + ' && !tab.isLoading();'), 10000);
  await M('win.setBounds({ x: -10000, y: -10000, width: 1060, height: 640 }); win.setOpacity(0.4);');
  await sleep(1000);
  ok(!(await shown()), 'no copy while the setting is off');
  ok(await M('return tab.executeJavaScript("typeof window.webkit + typeof window.__sfwbSubs");') === 'undefinedundefined',
    "the page can't see the script or its message handler");

  // The Settings checkbox, with its explanation.
  await M('tab.sendInputEvent({ type: "keyDown", keyCode: ",", modifiers: ["control"] });');
  const settings = code => M(`const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('sfwb://settings'));
    return w && w.webContents.executeJavaScript(${JSON.stringify(code)});`);
  ok(await until(() => settings('!!document.getElementById("opaqueSubs") && sfwb && 1')), 'Settings opens');
  ok(/burned into the video can't be exempted/.test(await settings('document.getElementById(document.getElementById("opaqueSubs").getAttribute("aria-describedby")).textContent')),
    'the checkbox explains, in visible text it is described by, what it can and cannot keep opaque');
  ok(await settings('document.getElementById("opaqueSubsRow").textContent.trim()') === 'Keep subtitles* opaque', 'it reads "Keep subtitles* opaque"');
  await settings('document.getElementById("opaqueSubs").click()');
  ok(await until(() => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).opaqueSubs === true, 3000), 'turning it on is saved');
  await M('win.focus(); tab.focus();');

  ok(await until(shown, 5000), 'the copy window appears over the faded window');
  ok(await until(async () => (await texts()).length === 5, 3000), 'with the five subtitle lines: ' + JSON.stringify(await texts()));
  ok(new Set(await texts()).size === 5 && (await texts()).includes('From a player in a frame') && (await texts()).includes('A WebVTT cue')
    && !(await texts()).some(t => /caption|subtitles$/i.test(t)), 'DOM, WebVTT and in-frame lines; not the CC buttons or the figure caption');
  const w = await M('return { op: win.getOpacity(), subsOp: subs.getOpacity(), focusable: subs.isFocusable(), parent: subs.getParentWindow() === win };');
  ok(w.op < 0.5 && w.subsOp === 1 && !w.focusable && w.parent, 'the copy is a fully opaque, unfocusable child of the window: ' + JSON.stringify(w));

  // Placement: the copy of the ArtPlayer line, on the screen, against the page's own text box.
  const place = await M(`const b = win.getContentBounds(), z = tab.getZoomFactor();
    const r = await tab.executeJavaScript('(() => { const g = document.createRange(); g.selectNodeContents(document.querySelector(".art-subtitle-line").firstChild); const q = g.getBoundingClientRect(); return [q.left, q.top, q.width, q.height]; })()');
    const sb = subs.getBounds();
    const c = await subs.webContents.executeJavaScript('(() => { const t = [...document.querySelectorAll(".t")].find(t => t.textContent === "Opaque subtitle line one"); const q = t.getBoundingClientRect(); return [q.left, q.top, q.width, q.height]; })()');
    return { page: [b.x + r[0] * z, b.y + r[1] * z, r[2] * z, r[3] * z], copy: [sb.x + c[0], sb.y + c[1], c[2], c[3]] };`);
  ok(place.page.every((v, i) => Math.abs(v - place.copy[i]) <= 1), 'the copy sits on the page text: ' + JSON.stringify(place));

  if (process.env.SHOT && process.platform === 'darwin') {
    const id = (await M('return win.getMediaSourceId();')).split(':')[1];
    execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', id, process.env.SHOT]);
    console.log('shot', process.env.SHOT);
  }

  // Zoom: the copy scales with the page.
  await M('tab.setZoomFactor(1.25);');
  await sleep(800);
  const z = await M(`const b = win.getContentBounds(), sb = subs.getBounds();
    const r = await tab.executeJavaScript('(() => { const g = document.createRange(); g.selectNodeContents(document.querySelector(".art-subtitle-line").firstChild); const q = g.getBoundingClientRect(); return [q.left, q.top]; })()');
    const c = await subs.webContents.executeJavaScript('(() => { const t = [...document.querySelectorAll(".t")].find(t => t.textContent === "Opaque subtitle line one"); const q = t.getBoundingClientRect(); return [q.left, q.top]; })()');
    return [b.x + r[0] * 1.25 - sb.x - c[0], b.y + r[1] * 1.25 - sb.y - c[1]];`);
  ok(Math.abs(z[0]) <= 1 && Math.abs(z[1]) <= 1, 'at 125% zoom it still sits on the text: ' + z);
  await M('tab.setZoomFactor(1);');

  // When it goes: full opacity, another tab, minimize, panic; and back.
  const bar = code => M(`return main.bars()[0].webContents.executeJavaScript(${JSON.stringify(code)});`);   // the toolbar's own calls
  const setOpacity = v => bar(`sfwb.invoke("setOpacity", ${v})`);
  await setOpacity(1);
  ok(!(await shown()), 'at 100% opacity there is no copy');
  await setOpacity(0.4);
  ok(await until(shown, 3000), 'fading the window brings it back');
  await bar('sfwb.invoke("newTab")');
  ok(await until(async () => !(await shown()), 2000), 'a new tab hides it');
  await bar('sfwb.invoke("closeTab", 1)');
  ok(await until(shown, 3000), 'closing it shows the copy again');
  await M('win.minimize();');
  ok(await until(async () => !(await shown()), 500), 'minimizing hides it (on the minimize event)');
  await sleep(800);
  ok(!(await shown()), 'and it stays hidden');
  await M('win.restore();');
  ok(await until(shown, 3000), 'restoring brings it back');
  ok(await M('main.togglePanic(); return subs.isVisible();') === false, 'panic hides it at once, before the window goes');
  await sleep(1000);
  ok(!(await shown()), 'and it stays hidden while panicked');
  await M('main.togglePanic();');
  ok(await until(shown, 4000), 'pressing panic again brings it back');
  await settings('document.getElementById("opaqueSubs").click()');
  ok(await until(async () => !(await shown()), 2000), 'switching the setting off hides it');

  await app.close();
  // Nothing went out: every TCP connection and every UDP datagram in the network log went to this computer.
  // (Chromium's IPv6 check "connects" a UDP socket to a public address without sending anything; that is allowed.)
  const log = fs.existsSync(netlog) ? JSON.parse(fs.readFileSync(netlog, 'utf8')) : null;
  if (process.env.NETLOG && log) fs.writeFileSync(process.env.NETLOG, JSON.stringify(log));
  const type = Object.fromEntries(Object.entries(log?.constants.logEventTypes || {}).map(([k, v]) => [v, k]));
  const out = (log?.events || []).filter(e => ['TCP_CONNECT_ATTEMPT', 'UDP_BYTES_SENT'].includes(type[e.type]))
    .map(e => e.params?.address).filter(a => a && !/^(127\.0\.0\.1|\[::1\]):/.test(a));
  const refused = new Set((log?.events || []).filter(e => type[e.type] === 'SOCKET_POOL_CONNECT_JOB_CREATED')
    .map(e => e.params?.group_id).filter(g => g && !/127\.0\.0\.1/.test(g)));
  ok(log && !out.length, `nothing left this computer (connections out: ${out.join(', ') || 'none'}; refused by name: ${[...refused].join(', ') || 'none'})`);
  server.close();
  fs.rmSync(userData, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})().catch(async e => { console.error(e); await app?.close().catch(() => {}); process.exit(1); });
