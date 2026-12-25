// Hiding, end to end: another opacity under the pointer, clicks going through with the opacity button left over the
// window, the taskbar disguise, and pausing on another sound output. Run: npm run test:hiding. Network: only 127.0.0.1.
// SHOTS=<folder> saves pictures of the panels.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');
const DIR = path.join(__dirname, '..');
const LINUX = process.platform === 'linux';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}
// With shown windows (CI): which window the system finds at a point, asked of the system itself. A number, or null where it can't be asked.
const { execFileSync } = require('node:child_process');
const windowAt = (x, y) => {
  if (!process.env.SFWB_SHOW) return null;
  if (process.platform === 'win32') return Number(execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type 'using System; using System.Runtime.InteropServices; public struct P { public int X, Y; } public class W { [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p); [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f); public static long At(int x, int y) { P p; p.X = x; p.Y = y; return GetAncestor(WindowFromPoint(p), 2).ToInt64(); } }'; [W]::At(${x}, ${y})`], { encoding: 'utf8' }));
  if (LINUX) return Number(/WINDOW=(\d+)/.exec(execFileSync('xdotool', ['mousemove', String(x), String(y), 'getmouselocation', '--shell'], { encoding: 'utf8' }))[1]);
  return null;
};
const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>Secret film</title><body>page'); });
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const U = `http://127.0.0.1:${server.address().port}/`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-hiding-')), noHelpers = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-nohelpers-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, vpn: 'off', dns: 'system', adblock: false, opacity: 0.6, panicAction: 'cover' }));
  const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')), args: [DIR, U], env: localEnv(userData, { SFWB_HELPERS: noHelpers }) });
  let said = '', over = false;
  app.process().stderr.on('data', d => { said = (said + d).slice(-3000); });
  app.process().on('exit', (code, signal) => { if (!over) ok(false, `the browser died: ${code ?? signal}\n${said}`); });
  const M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const need = f => process.mainModule.require(${JSON.stringify(DIR + path.sep)} + f), main = need('main.js'), hiding = need('hiding.js');
    const w = main.wins()[0]; return (async () => { ${body} })();`), arg);
  const bar = code => M('return w.bar.webContents.executeJavaScript(arg, true);', code);
  const thr = code => M('return w.through.webContents.executeJavaScript(arg, true);', code);
  const near = (a, b) => Math.abs(a - b) < 0.011;
  const opacity = v => LINUX || until(async () => near(await M('return w.win.getOpacity();'), v), 3000);
  const shot = async (view, name) => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + '.png'), Buffer.from(await M(`return (await ${view}.webContents.capturePage()).toPNG().toString('base64');`), 'base64')); };
  try {
    ok(await until(() => M('return w.wc.getTitle() === "Secret film";'), 15000), 'the browser is up');
    // The pointer is made up from here on, starting away from the window.
    await M(`global.at = { x: -50000, y: -50000 }; electron.screen.getCursorScreenPoint = () => global.at;
      global.over = () => { const b = w.win.getContentBounds(); global.at = { x: b.x + 200, y: b.y + 300 }; }; global.away = () => { global.at = { x: -50000, y: -50000 }; };`);
    if (process.env.SFWB_SHOW) ok(await opacity(0.6), 'the window opens at its saved opacity'); else await M('w.applyOpacity();');   // see env.js
    await M('over();'); await sleep(400);
    ok(await opacity(0.6), 'off: the pointer changes nothing');
    await bar('sfwb.invoke("setHover", true, 0.9)');
    ok(await opacity(0.9), 'the second slider shows the opacity it sets');
    await bar('sfwb.invoke("opacityClosed")');
    ok(await opacity(0.9), 'under the pointer the window has it');
    await M('away();');
    ok(await opacity(0.6), 'and its own when the pointer leaves');
    ok(near(await M('return w.baseOpacity;'), 0.6), 'which is kept');

    // The panel in the toolbar.
    await M('w.showBar();');
    await bar('document.getElementById("opacity").click()');
    ok(await until(() => bar('!pop.hidden && document.getElementById("opacity").getAttribute("aria-expanded") === "true" && document.getElementById("hoverOn").checked && document.getElementById("hoverSlider").value === "0.9"')), 'the opacity button opens the panel, with the settings in it');
    await until(() => M('return w.barHeight > 200;')); await sleep(200);
    ok(await bar('(() => { const r = pop.getBoundingClientRect(); return r.bottom <= innerHeight && pop.scrollHeight <= pop.clientHeight + 1; })()'), 'all of it in view');
    await shot('w.bar', 'desktop-opacity');

    const mid = await M('const b = w.win.getContentBounds(); return { x: b.x + Math.round(b.width / 3), y: b.y + b.height - 80 };'), before = windowAt(mid.x, mid.y);
    const hwnd = v => M(`return Number(${v}.getNativeWindowHandle().readBigUInt64LE(0));`);
    if (process.platform === 'win32' && before) ok(before === await hwnd('w.win'), 'at first a click in the window is its own');
    // Clicks go through. What the window was told is recorded: Electron can't be asked.
    await M('global.told = []; const f = w.win.setIgnoreMouseEvents; w.win.setIgnoreMouseEvents = function (on) { global.told.push(on); return f.call(this, on); };');
    const told = () => M('return global.told.at(-1);');
    await bar('document.getElementById("through").click()');
    ok(await until(async () => await told() === true && await M('return w.clickThrough;')), 'the switch lets clicks through');
    ok(await until(() => M('return w.through?.isVisible() && !w.barShown;')), 'the toolbar goes, and the small window with the opacity button comes');
    ok(await M('return w.win.isAlwaysOnTop() && !w.pinned;'), 'the window stays on top without being pinned');
    ok(await until(() => thr('document.body.classList.contains("open") && document.getElementById("through").checked')), 'its panel is open, so it can be turned off at once');
    await sleep(200);
    ok(await thr('(() => { const p = document.getElementById("pop"); return p.scrollHeight <= document.getElementById("box").clientHeight + 1 && p.getBoundingClientRect().bottom <= innerHeight + 1; })()'), 'all of it in view');
    await shot('w.through', 'desktop-through');
    ok(await until(() => M('return w.through.getBounds().width < 40;'), 6000), `the panel closes when the pointer stays away; the button stays: ${JSON.stringify(await M('return [w.through.getBounds(), w.throughIsOpen, w.through.isVisible()];'))}`);
    await shot('w.through', 'desktop-through-button');
    const b = await M('return { t: w.through.getBounds(), w: w.win.getContentBounds() };');
    if (before) {
      const now = windowAt(mid.x, mid.y), at = windowAt(b.t.x + 15, b.t.y + 15);
      ok(now !== before, `the system sends a click there to what's behind: ${before} ${now}`);
      ok(at !== now && (process.platform !== 'win32' || at === await hwnd('w.through')), `and one on the button to the button: ${at}`);
    }
    ok(b.t.x > b.w.x && b.t.x + 30 <= b.w.x + b.w.width && b.t.y > b.w.y, 'it is over the window');
    await M('over();'); await sleep(300);
    ok(await opacity(0.6) && await M('return !w.barShown;'), 'the pointer does nothing to the window');
    await M('const [x, y] = w.win.getPosition(); w.win.setPosition(x - 40, y - 30);');
    ok(await until(async () => { const n = await M('return w.through.getBounds();'); return n.x === b.t.x - 40 && n.y === b.t.y - 30; }), 'the button moves with it');
    await M('main.togglePanic();');
    ok(await until(async () => await told() === false && await M('return !w.through.isVisible() && !w.win.isAlwaysOnTop();')), 'the panic page takes clicks, without the button');
    ok(await opacity(1), 'and is opaque');
    await M('main.togglePanic();');
    ok(await until(async () => await told() === true && await M('return w.through.isVisible() && w.win.isAlwaysOnTop();')), 'after it, clicks go through again');
    ok(await opacity(0.6), 'at the old opacity');
    await thr('document.getElementById("b").click()');
    ok(await until(() => M('return w.through.getBounds().width > 200;')), 'the button opens the panel');
    await thr('document.getElementById("through").click()');
    ok(await until(async () => await told() === false && await M('return !w.clickThrough && !w.through.isVisible() && w.barShown && !w.win.isAlwaysOnTop();')), 'whose switch turns it off');
    ok(await until(() => bar('!pop.hidden')), 'back in the toolbar, with the panel');
    if (before) ok(windowAt(mid.x, mid.y) === before, 'clicks are its own again');
    await M('away();');
    ok(await opacity(0.6), 'and the opacity is still right');
    await bar('document.getElementById("opacity").click()');
    ok(await bar('sfwb.invoke("setOpacity", "x").then(() => sfwb.invoke("setHover", true, 9))').then(() => M('return w.baseOpacity > 0 && need("main.js") && true;')), '(nonsense from a page is refused)');

    // Disguise.
    await M('global.titles = () => w.win.getTitle();');
    ok(await M('return hiding.BUILT_IN.every(([id]) => hiding.image(id));'), 'the four built-in pictures are there');
    await bar('sfwb.invoke("setDisguise", "calculator")');
    ok(await M('return !hiding.worn() && w.win.getTitle() === "SFW Browser";'), 'chosen: nothing until the panic shortcut');
    await M('main.togglePanic();');
    ok(await M('return hiding.worn() === "calculator" && w.win.getTitle() === "Calculator";'), 'the panic shortcut puts it on');
    await M('main.togglePanic();');
    ok(await M('return !hiding.worn() && w.win.getTitle() === "SFW Browser";'), 'and takes it off');
    await bar('sfwb.invoke("set", "disguiseAlways", true)');
    ok(await M('return w.win.getTitle() === "Calculator";'), 'all the time, when asked');
    const pic = path.join(userData, 'Budget 2027.png');
    fs.copyFileSync(path.join(DIR, 'inject', 'icon.png'), pic);
    await M('electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [arg] });', pic);
    const d = await bar('sfwb.invoke("setDisguise", "choose")');
    ok(d.id === 'custom' && d.picture.startsWith('data:image/png') && await M('return w.win.getTitle() === "Budget 2027" && hiding.image("custom").getSize().width === 512;'), "a picture of the user's own, named after its file");
    const ico = await M('return hiding.ico(hiding.image("notes").resize({ width: 256, height: 256 }).toPNG()).toString("base64");').then(s => Buffer.from(s, 'base64'));
    ok(ico.readUInt32LE(0) === 0x10000 && ico.readUInt16LE(4) === 1 && ico.readUInt32LE(18) === 22 && ico.readUInt32LE(14) === ico.length - 22 && ico.toString('latin1', 23, 26) === 'PNG', 'an .ico for the Windows taskbar');
    await bar('sfwb.invoke("openSettings")');
    const settings = f => M('const s = electron.BrowserWindow.getAllWindows().find(x => x.webContents.getURL().startsWith("sfwb://settings")); return s && s.webContents.executeJavaScript(arg);', f);
    ok(await until(() => settings('document.getElementById("disguise").value === "custom" && document.getElementById("disguise").options.length === 7 && !document.getElementById("disguisePic").hidden && document.getElementById("pauseOnOutput").checked')), 'Settings shows it, and pausing on another output is on by default');
    await settings('document.getElementById("disguise").scrollIntoView({ block: "center" })'); await sleep(200);
    if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'desktop-settings.png'), Buffer.from(await M('const s = electron.BrowserWindow.getAllWindows().find(x => x.webContents.getURL().startsWith("sfwb://settings")); return (await s.webContents.capturePage()).toPNG().toString("base64");'), 'base64'));
    await bar('sfwb.invoke("setDisguise", "")');
    ok(await M('return !hiding.worn() && w.win.getTitle() === "SFW Browser";'), 'off again');

    // Sound output. The toolbar can name the outputs; websites can't.
    ok(typeof await bar('soundOutput()') === 'string', 'the output in use is read');
    if (process.env.SFWB_SINKS) {   // CI: two outputs, and the system's default moves from one to the other
      const was = await M('return hiding.linuxOutput();');
      execFileSync('pactl', ['set-default-sink', 'two']);
      ok(was === 'one' && await until(async () => await M('return hiding.linuxOutput();') === 'two', 5000), `another default output is seen: ${was} / ${await M('return hiding.linuxOutput();')}`);
    }
    ok(await M('return w.wc.executeJavaScript("navigator.mediaDevices ? navigator.mediaDevices.enumerateDevices().then(d => d.every(x => !x.label)) : true");'), 'a website gets no names of them');
    const S1 = 'Sink #1\n\tName: pci\n\tActive Port: speaker\nSink #2\n\tName: usb\n\tActive Port: line\n';
    ok(await M('return [hiding.sinkInUse("Default Sink: pci\\n", arg), hiding.sinkInUse("Default Sink: pci\\n", arg.replace("speaker", "headphones")), hiding.sinkInUse("", arg)].join();', S1) === 'pci speaker,pci headphones,', 'on Linux, another port of the same output counts too');
    const r = await M(`let now = 'a', audible = true, on = true, n = 0; const check = hiding.watchSound({ enabled: () => on, audible: () => audible, ask: async () => now, changed: () => n++ }), out = [];
      await check(); await check(); out.push(n); now = 'b'; await check(); await check(); out.push(n);
      audible = false; await check(); now = 'c'; await check(); audible = true; await check(); out.push(n);
      on = false; await check(); now = 'd'; await check(); out.push(n); on = true; audible = false; return out;`);
    ok(r.join() === '0,1,1,1', `it pauses once per change, only while something plays, and not when turned off: ${r}`);
  } catch (e) { ok(false, e.stack); }
  over = true;
  await app.close().catch(() => {});
  server.close();
  for (const d of [userData, noHelpers]) fs.rmSync(d, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
