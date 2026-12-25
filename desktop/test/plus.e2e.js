// Video+ player, end to end: which media the buttons work on (never another one), the floating buttons (each its own
// window: click, drag, panic), going on where a video was left, intros, the next episode, speed, silence and noise.
// Run: npm run test:plus. Network: only 127.0.0.1 and localhost. No sound comes out (--mute-audio). SHOTS=<folder> saves pictures.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');
const DIR = path.join(__dirname, '..');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}
// The real mouse, on a screen nobody uses (CI): pressed at the first point, moved to the others, let go.
const REAL = process.env.SFWB_SHOW && process.platform !== 'darwin';
function mouse(...points) {
  if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type 'using System; using System.Runtime.InteropServices; public class M { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e); }';
    ${points.map(([x, y], i) => `[M]::SetCursorPos(${x}, ${y}); Start-Sleep -Milliseconds 250;${i ? '' : ' [M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 100;'}`).join(' ')} [M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)`]);
  else execFileSync('xdotool', points.flatMap(([x, y], i) => ['mousemove', x, y, 'sleep', .25, ...(i ? [] : ['mousedown', 1, 'sleep', .1])]).concat('mouseup', 1).map(String));
}
// A sound file plays in a video element too: `seconds` of 0.5 s tone and 1.5 s silence, or of tone alone.
function wav(seconds, gaps) {
  const rate = 8000, b = Buffer.alloc(44 + seconds * rate, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + seconds * rate, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(seconds * rate, 40);
  for (let i = 0; i < seconds * rate; i++) if (!gaps || i % (2 * rate) < rate / 2) b[44 + i] = 128 + 40 * Math.sin(i * .35);
  return b;
}
const FILES = { '/long.wav': wav(600), '/other.wav': wav(300), '/gaps.wav': wav(400, true), '/short.wav': wav(20) };
const V = (id, src, more = '') => `<video id="${id}" src="${src}" style="position:absolute;left:0;top:0;width:600px;height:330px;background:#123" ${more}></video>`;
let PORT;
const PAGES = {
  '/film': () => V('v', '/long.wav') + '<title>The film</title>',
  '/auto': () => V('v', '/other.wav', 'autoplay') + '<title>Opened after</title>',
  '/clip': () => '<title>News</title><video id="ad" src="/short.wav" autoplay loop style="position:absolute;right:0;bottom:0;width:200px;height:110px"></video><video id="silent" src="/other.wav" autoplay muted style="position:absolute;left:0;top:0;width:600px;height:330px"></video>',
  '/frame': () => `<title>Player inside</title><iframe src="http://localhost:${PORT}/film" allow="autoplay" style="border:0;position:absolute;left:0;top:0;width:640px;height:360px"></iframe><a href="/episode-2" style="position:absolute;top:400px;left:10px">Sonraki Bölüm »</a>`,
  '/episode-2': () => '<title>Episode 2</title>second',
  '/intro': () => V('v', '/long.wav') + '<title>Show</title><button id="s" style="position:absolute;left:400px;top:250px" onclick="v.currentTime=90;this.remove();window.n=(window.n||0)+1">Skip Intro</button><button style="position:absolute;left:10px;top:400px" onclick="window.wrong=1">Skip intro (below the video)</button>',
  '/gaps': () => V('v', '/gaps.wav') + '<title>Lecture</title>',
};
const server = http.createServer((q, r) => {
  const u = q.url.split('?')[0], f = FILES[u];
  if (f) {
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], f.length - 1) : f.length - 1;
    r.writeHead(m ? 206 : 200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(m ? { 'content-range': `bytes ${a}-${b}/${f.length}` } : {}) });
    return r.end(f.subarray(a, b + 1));
  }
  r.writeHead(PAGES[u] ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  r.end(PAGES[u] ? '<!doctype html><body>' + PAGES[u]() : '');
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  PORT = server.address().port;
  const U = p => `http://127.0.0.1:${PORT}${p}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-plus-')), noHelpers = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-nohelpers-'));
  const settings = { importOffered: true, panicSetUp: true, vpn: 'off', dns: 'system', adblock: false, panicAction: 'cover', opacity: 1, bounds: { x: 100, y: 100, width: 900, height: 640 } };
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings));
  const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')), args: [DIR, '--mute-audio', U('/film')], env: localEnv(userData, { SFWB_HELPERS: noHelpers }) });
  let said = '', over = false;
  app.process().stderr.on('data', d => { said = (said + d).slice(-3000); });
  app.process().on('exit', (code, signal) => { if (!over) ok(false, `the browser died: ${code ?? signal}\n${said}`); });
  const M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const need = f => process.mainModule.require(${JSON.stringify(DIR + path.sep)} + f), main = need('main.js'), plus = need('video-plus.js'), plugins = need('plugins.js');
    const w = main.wins()[0], floats = electron.BrowserWindow.getAllWindows().filter(x => !x.isDestroyed() && x.webContents.getURL().startsWith('sfwb://media-button'));
    return (async () => { ${body} })();`), arg);
  const js = (code, i) => Promise.race([M('const t = arg[1] === undefined ? w.tab : w.tabs[arg[1]]; return t.webContents.executeJavaScript(arg[0], true);', [code, i]), sleep(6000).then(() => { throw new Error('no answer: ' + code); })]);
  const inFrame = code => M('return w.wc.mainFrame.frames[0].executeJavaScript(arg, true);', code);
  const click = (x, y) => M('for (const type of ["mouseDown", "mouseUp"]) w.wc.sendInputEvent({ type, x: arg[0], y: arg[1], button: "left", clickCount: 1 });', [x, y]);
  const state = () => M('return plus.calls.state();');
  const set = (key, value) => M('return plus.calls.set({ key: arg[0], value: arg[1] });', [key, value]);
  const open = async p => { await M('return w.wc.loadURL(arg);', U(p)); await sleep(150); };
  const newTab = p => M('w.addTab(arg, true); ', U(p));
  const press = id => M('return w && plus.button(floats.find(x => x.webContents.getURL().endsWith("?" + arg)).webContents, "down"), plus.button(floats.find(x => x.webContents.getURL().endsWith("?" + arg)).webContents, "up");', id);
  const playing = (code = 'v', i) => js(`!${code}.paused`, i);
  const shot = async (pick, name) => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + '.png'), Buffer.from(await M(`return (await ${pick}.capturePage()).toPNG().toString('base64');`), 'base64')); };
  try {
    ok(await until(() => M('return w.wc.getTitle() === "The film" && plugins.enabled("video-plus");'), 15000), 'on by default');
    ok(await until(() => js('v.readyState > 2')) && !(await state()).media, 'a video that was not started is not in use');
    ok(await M('return floats.length === 0;'), 'no button until one is picked');

    // The buttons.
    await set('buttons', ['play', 'back', 'forward', 'mute', 'up', 'down', 'nonsense']);
    ok(await until(() => M('return floats.length === 6 && floats.every(x => x.isVisible() && x.isAlwaysOnTop() && !x.isFocusable());')), 'six buttons, each a window of its own, on top and never taking the focus');
    ok(new Set(await M('return floats.map(x => x.getPosition().join());')).size === 6, 'side by side');
    await press('play'); await sleep(400);
    ok(!(await playing()), 'with no video in use, Play starts nothing');
    // Started on the page (its video has no controls: the click is followed by the page's play()).
    await js('v.onclick = () => v.paused ? v.play() : v.pause(); 0');
    await click(200, 150);
    ok(await until(async () => { const s = await state(); return s.media?.playing && s.media.title === 'The film'; }), 'started by a click: now it is the one in use');
    await press('play');
    ok(await until(async () => !(await playing()) && !(await state()).media.playing), 'the button pauses it');
    await press('play');
    ok(await until(() => playing()), 'and plays it');
    if (REAL) {
      const at = () => M('const b = floats.find(x => x.webContents.getURL().endsWith("?play")); return [...b.getPosition(), b.getSize()[0], w.win.isFocused()];');
      const [x, y, size, focus] = await at(), mid = d => [x + size / 2 + d, y + size / 2 + d];
      mouse(mid(0));
      ok(await until(async () => !(await playing())), `a real click on the button pauses (${size} px)`);
      mouse(mid(0));
      ok(await until(() => playing()), 'and plays');
      mouse(mid(0), mid(-40), mid(-100));
      const to = await at();
      ok(Math.abs(to[0] - x + 100) < 4 && Math.abs(to[1] - y + 100) < 4 && to[2] === size, `a real drag moves it: ${x},${y} to ${to}`);
      ok(await playing() && to[3] === focus, 'without pressing it, and the focus stays where it was');
    }
    await js('v.currentTime = 100; 0');
    await press('forward');
    ok(await until(async () => Math.abs(await js('v.currentTime') - 110) < 2), 'forward 10 seconds');
    await press('back');
    ok(await until(async () => Math.abs(await js('v.currentTime') - 100) < 2.5), 'back 10 seconds');
    await press('mute');
    ok(await until(async () => await js('v.muted') && await M('return floats.find(x => x.webContents.getURL().endsWith("?mute")).webContents.executeJavaScript("b.title === \'Sound on\'");')), 'mute, and the button says so');
    await press('mute'); await press('down'); await press('down'); await press('up');
    ok(await until(async () => !(await js('v.muted')) && Math.abs(await js('v.volume') - .9) < .01), 'sound on, two steps down, one up');

    // Never another media.
    await newTab('/clip');
    ok(await until(() => M('return w.wc.getTitle() === "News";')) && await until(() => js('!ad.paused && !silent.paused')), 'another tab, with an ad and a silent clip playing by themselves');
    await sleep(500);
    ok((await state()).media.title === 'The film', 'the film stays the one in use');
    await press('play');
    ok(await until(async () => !(await playing('v', 0))) && await js('!ad.paused && !silent.paused'), 'the button pauses the film, nothing else');
    await sleep(300);
    ok((await state()).media.title === 'The film', 'and paused, it still is the one');
    await press('play');
    ok(await until(() => playing('v', 0)), 'so Play plays the film');
    await newTab('/auto');
    ok(await until(async () => (await state()).media?.title === 'Opened after'), "a page opened for its video: that is the one now");
    await press('play');
    ok(await until(async () => !(await playing())) && await playing('v', 0), 'only it is paused');
    await M('w.closeTab(w.current);');
    ok(await until(async () => (await state()).media?.title === 'The film'), 'its tab is closed: the film, still playing, is the one again');
    await press('play');
    ok(await until(async () => !(await playing('v', 0))) && await js('!ad.paused && !silent.paused', 1), 'and it is what the button pauses');
    await newTab('/auto');
    ok(await until(async () => (await state()).media?.title === 'Opened after'), '(another page opened for its video)');
    await M('w.closeTab(w.current);'); await sleep(500);
    ok(!(await state()).media, 'closed with the film paused: none is in use');
    await press('play'); await sleep(400);
    ok(!(await playing('v', 0)) && await js('!ad.paused && !silent.paused', 1), 'and Play starts nothing');
    await M('w.closeTab(1);');
    await M('w.select(0);'); await click(200, 150);
    ok(await until(async () => (await state()).media?.playing), '(the film again)');

    // Drag and panic.
    const at = () => M('return floats.find(x => x.webContents.getURL().endsWith("?play")).getPosition();');
    const from = await at();
    await M(`global.at = { x: 500, y: 400 }; global.real = electron.screen.getCursorScreenPoint; electron.screen.getCursorScreenPoint = () => ({ ...global.at }); const b = floats.find(x => x.webContents.getURL().endsWith("?play")).webContents;
      plus.button(b, 'down'); global.at.x -= 120; global.at.y -= 80; plus.button(b, 'move'); plus.button(b, 'up'); electron.screen.getCursorScreenPoint = global.real;`);
    ok(await until(async () => { const p = await at(); return p[0] === from[0] - 120 && p[1] === from[1] - 80; }), 'a button is dragged where wanted');
    ok(await playing(), 'and dragging it presses nothing');
    const kept = await at();
    await M('main.togglePanic();');
    ok(await M('return floats.length === 0;') && !(await playing()), 'the panic shortcut takes the buttons away at once');
    await M('main.togglePanic();');
    ok(await until(() => M('return floats.length === 6 && floats.every(x => x.isVisible());')) && String(await at()) === String(kept), 'after it they are back where they were');
    await set('opacity', .3); await set('hover', .8);
    ok(await until(() => M('const p = floats[0].webContents; return p.executeJavaScript("document.body.style.getPropertyValue(\'--idle\') === \'0.3\' && document.body.style.getPropertyValue(\'--hover\') === \'0.8\'");')), 'their two opacities');
    await set('opacity', 1); await sleep(250);
    for (const id of ['play', 'back', 'mute', 'down']) await shot(`floats.find(x => x.webContents.getURL().endsWith("?${id}")).webContents`, 'plus-button-' + id);
    await set('buttons', ['play']);
    ok(await until(() => M('return floats.length === 1;')), 'one left when the others are unpicked');

    // Going on where it was left.
    await js('v.play(); v.currentTime = 250; 0'); await sleep(300); await js('v.pause(); 0'); await sleep(300);
    await open('/film?utm_source=x');
    ok(await until(async () => Math.abs(await js('v.currentTime') - 248) < 1.5), 'the same video goes on where it was left: ' + await js('v.currentTime'));
    await open('/film?t=5'); await sleep(500);
    ok(await js('v.currentTime') < 1, 'not when the address names a time');
    await open('/film?e=2'); await sleep(500);
    ok(await js('v.currentTime') < 1, 'nor for another address');
    ok(await until(() => { const f = fs.readFileSync(path.join(userData, 'watched.json'), 'utf8'); return f.length > 20 && !f.includes('127.0.0.1') && !f.includes('film'); }), 'the file names no site');
    await open('/film'); await until(async () => await js('v.currentTime') > 200);
    await js('v.onclick = () => v.play(); 0'); await click(200, 150); await until(async () => (await state()).media?.playing);
    await js('v.currentTime = 595; 0'); await sleep(400); await js('v.pause(); 0'); await sleep(300);
    await open('/film'); await sleep(500);
    ok(await js('v.currentTime') < 1, 'a video seen to the end starts again');
    await js('v.onclick = () => v.play(); 0'); await click(200, 150); await until(async () => (await state()).media?.playing); await js('v.currentTime = 300; 0'); await sleep(300); await js('v.pause(); 0'); await sleep(200);
    await M('w.bar.webContents.executeJavaScript("sfwb.invoke(\'clearHistory\')")'); await sleep(200);
    await open('/film'); await sleep(500);
    ok(await js('v.currentTime') < 1, 'Clear History forgets it');
    await M('w.addTab(arg, true, undefined, false, true);', U('/film')); await until(() => js('v.readyState > 2'));
    await js('v.onclick = () => v.play(); 0'); await click(200, 150); await until(async () => (await state()).media?.playing); await js('v.currentTime = 200; 0'); await sleep(300); await js('v.pause(); 0'); await sleep(300);
    ok(await M('return !!w.tab.secret;') && await M('return !JSON.stringify(plus.test.watched()).includes(",200,");'), 'a private tab leaves nothing');
    await M('w.closeTab(w.current);');

    // Intros and episodes.
    await open('/intro'); await js('v.onclick = () => v.play(); 0'); await click(200, 100);
    ok(await until(() => js('window.n === 1 && v.currentTime > 89')), "the site's Skip Intro button is pressed");
    ok(await js('!window.wrong'), 'only the one over the video');
    await open('/frame'); await until(() => inFrame('v.readyState > 2')); await inFrame('v.play(); 0');
    ok(await until(async () => (await state()).media?.title === 'Player inside'), 'a player in a frame from another site counts too');
    await press('play');
    ok(await until(() => inFrame('v.paused')) && await until(async () => !(await state()).media.playing), 'and the button works on it');
    await press('play'); await inFrame('v.currentTime = 599.7; 0'); ok(await until(() => inFrame('v.ended')), 'it plays to its end'); await sleep(3000);
    ok((await M('return w.wc.getTitle();')) === 'Player inside', 'when it ends, the page stays: next episode is off by default');
    await set('next', true); await inFrame('v.currentTime = 599; v.play(); 0');
    ok(await until(() => M('return w.wc.getTitle() === "Episode 2";'), 9000), 'turned on, it goes to the next episode');

    // Speed.
    await open('/film'); await js('v.onclick = () => v.play(); 0'); await click(200, 100); await until(async () => (await state()).media?.playing);
    await M('plus.calls.rate({ rate: 1.5 });');
    ok(await until(async () => await js('v.playbackRate') === 1.5), 'speed 1.5');
    await open('/auto');
    ok(await until(async () => await js('v.playbackRate') === 1.5), 'kept for the next video in the tab');
    await sleep(1700); await js('v.playbackRate = 2; 0');
    ok(await until(async () => (await state()).rate === 2), "the site's own speed menu counts too");
    await M('plus.calls.rate({ rate: 1 });');

    // Silence and noise.
    await open('/gaps'); await set('silence', true); await js('v.onclick = () => v.play(); 0'); await click(200, 100);
    ok(await until(async () => (await state()).media?.sound === 'ok'), 'the sound can be worked on: ' + (await state()).media?.sound);
    const rates = await js('new Promise(r => { const s = new Set(), t = setInterval(() => s.add(v.playbackRate), 20); setTimeout(() => { clearInterval(t); r([...s].sort()); }, 3500); })');
    ok(String(rates) === '1,4', 'silent parts go by at 4 times the speed, the rest as it is: ' + rates);
    const t0 = await js('v.currentTime'); await sleep(4000);
    const went = await js('v.currentTime') - t0;
    ok(went > 6, `so 4 seconds cover ${went.toFixed(1)}`);
    await set('silence', false);
    ok(await until(async () => await js('v.playbackRate') === 1), 'turned off: the normal speed');
    await set('noise', 3); await sleep(500);
    ok(await playing() && (await state()).media.sound === 'ok', 'with noise removal it plays on');
    await set('noise', 0);

    // The panel.
    await M('w.showBar();');
    const bar = code => M('return w.bar.webContents.executeJavaScript(arg, true);', code);
    ok(await until(() => bar('!!document.querySelector(\'.plug[data-id="video-plus"]\')')), 'its icon is in the toolbar');
    await bar('document.querySelector(\'.plug[data-id="video-plus"]\').click()');
    const popup = code => M('const f = w.bar.webContents.mainFrame.framesInSubtree.find(x => x.url.startsWith("sfwb-plugin://video-plus/")); return f && f.executeJavaScript(arg, true);', code);
    ok(await until(() => popup('document.getElementById("now").textContent === "Playing: Lecture"')), 'the panel says what is in use');
    await sleep(400);
    const fit = await popup('[document.documentElement.scrollHeight, innerHeight, document.documentElement.scrollWidth, innerWidth]');
    ok(fit[0] <= fit[1] && fit[2] <= fit[3], 'all of it in view: ' + fit);
    await shot('w.bar.webContents', 'plus-panel');
    await popup('document.querySelector("[data-id=forward]").click()');
    ok(await until(() => M('return floats.length === 2;')), 'a button is picked in it');
    await popup('document.querySelector("#noise [data-value=\\"2\\"]").click(); document.querySelector("[data-key=next]").click()');
    ok(await until(async () => { const p = (await state()).prefs; return p.noise === 2 && p.next === false; }), 'and the rest set');

    // Off and on.
    await M('plugins.setEnabled("video-plus", false);');
    ok(await until(() => M('return floats.length === 0;')) && await playing(), 'turned off: the buttons go, the video plays on');
    await M('plugins.setEnabled("video-plus", true);');
    ok(await until(async () => { const s = await state(); return s.media?.title === 'Lecture' && s.prefs.noise === 2; }) && await until(() => M('return floats.length === 2;')), 'on again, with the page open: as before');
    over = true;
    const gone = new Promise(r => app.process().once('exit', () => r(true)));
    await M('setTimeout(() => w.win.close(), 50);');
    ok(await Promise.race([gone, sleep(8000)]), 'closing the last window ends the app, buttons or not');
  } catch (e) { ok(false, e.stack); }
  over = true;
  await Promise.race([app.close().catch(() => {}), sleep(4000)]);
  server.close(); server.closeAllConnections();
  for (const d of [userData, noHelpers]) fs.rmSync(d, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
