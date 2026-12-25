// Mobile sites, end to end: what a site is told, in the first request and in the page, tab by tab; pop-ups; the window's
// width; and what comes back after a restart. Run: npm run test:mobile. Network: only 127.0.0.1.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');
const DIR = path.join(__dirname, '..');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}
const asked = [];
const phone = ua => /Android.*Mobile/.test(ua);
const server = http.createServer((q, r) => {
  asked.push({ url: q.url, phone: phone(q.headers['user-agent']) });
  // Like many sites: a phone is sent to the m. address, a computer back from it.
  if (q.url === '/site' && phone(q.headers['user-agent'])) { r.writeHead(302, { location: '/m/site' }); return r.end(); }
  if (q.url === '/m/site' && !phone(q.headers['user-agent'])) { r.writeHead(302, { location: '/site' }); return r.end(); }
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end(`<!doctype html><title>Page</title><meta name="viewport" content="width=device-width"><body>${q.url}${q.url === '/frame' ? '' : '<iframe src="/frame"></iframe>'}`);
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const U = p => `http://127.0.0.1:${server.address().port}${p}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-mobile-')), noHelpers = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-nohelpers-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, vpn: 'off', dns: 'system', adblock: false }));
  let over = false;
  const launch = async (...urls) => {
    const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')), args: [DIR, ...urls], env: localEnv(userData, { SFWB_HELPERS: noHelpers }) });
    let said = '';
    app.process().stderr.on('data', d => { said = (said + d).slice(-3000); });
    app.process().on('exit', (code, signal) => { if (!over && !app.done) ok(false, `the browser died: ${code ?? signal}\n${said}`); });
    app.M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const main = process.mainModule.require(${JSON.stringify(path.join(DIR, 'main.js'))}); const w = main.wins()[0]; return (async () => { ${body} })();`), arg);
    app.page = (i, code) => app.M(`return w.tabs[${i}].webContents.executeJavaScript(arg, true);`, code);
    return app;
  };
  let app = await launch(U('/site'));
  // What a page can see of it: the user agent, and what Chromium adds to it.
  const says = i => app.page(i, 'JSON.stringify([/Android.*Mobile/.test(navigator.userAgent), navigator.userAgentData.mobile, navigator.userAgentData.platform === "Android", navigator.platform.startsWith("Linux arm"), location.pathname])');
  const PHONE = p => JSON.stringify([true, true, true, true, p]);
  const computer = async (i, p) => { const s = JSON.parse(await says(i)); return !s[0] && !s[1] && !s[2] && s[4] === p; };
  const width = () => app.M('return w.win.getBounds().width;');
  const button = () => app.M('return w.bar.webContents.executeJavaScript(`[document.getElementById("mobile").getAttribute("aria-pressed"), document.getElementById("mobile").title].join(" ")`);');
  const press = () => app.M('await w.bar.webContents.executeJavaScript(`document.getElementById("mobile").click()`);');
  try {
    ok(await until(() => computer(0, '/site'), 15000), 'a tab starts with the usual site');
    ok(await until(async () => await button() === 'false Show the mobile site (Ctrl+Shift+M)'), 'the button is off');
    const wide = await width();
    asked.length = 0;
    await press();
    ok(await until(async () => await says(0) === PHONE('/m/site')), 'the button: the site takes the browser for a phone, in every way a page can ask');
    ok(await until(() => asked.some(a => a.url === '/frame')) && asked.every(a => a.phone), 'from the first request on, frames too');
    ok(await button() === 'true Show the desktop site (Ctrl+Shift+M)', 'the button is on');
    ok(wide > 600 && await width() === 430, `the window is as wide as a phone: ${wide} to ${await width()}`);
    await app.M(`await w.wc.loadURL(arg);`, U('/other').replace('127.0.0.1', 'localhost'));
    ok(await says(0) === PHONE('/other'), 'it holds on the next site');

    asked.length = 0;
    await app.page(0, 'window.open("/popup"); 1');
    ok(await until(async () => await says(1) === PHONE('/popup')) && asked.every(a => a.phone), "a page's pop-up shows mobile sites too");
    await app.M('w.newTab();');
    await app.M('await w.wc.loadURL(arg);', U('/new'));
    ok(await computer(2, '/new'), "a new tab doesn't");
    ok(await until(async () => (await button()).startsWith('false')), 'and its button is off');
    await app.M('w.closeTab(1);');

    await sleep(300);
    await app.M('for (const x of main.wins()) x.saveSession(true); return 1;');
    app.done = true; await app.close();
    asked.length = 0;
    app = await launch();
    ok(await until(() => app.M('return w.tabs.length === 2 && w.current === 1;'), 15000), 'after a restart both tabs are back');
    ok(await until(() => computer(1, '/new')), 'the usual one as it was');
    await app.M('w.select(0);');
    ok(await until(async () => await says(0) === PHONE('/other')) && asked.filter(a => a.url === '/other').every(a => a.phone), 'the mobile one too, from its first request');

    // From the keyboard, and back to the usual site and width.
    await app.M('w.win.setBounds({ ...w.win.getBounds(), width: 900 }); await w.wc.loadURL(arg);', U('/m/site'));
    const key = () => app.M(`w.key({ preventDefault() {} }, { type: 'keyDown', key: 'M', control: true, shift: true, alt: false, meta: false }); return 1;`);
    await key();
    ok(await until(() => computer(0, '/site')), 'Ctrl+Shift+M: the usual site again');
    ok(await width() === 900, 'a window that is wide already stays as it is');
    await key(); await until(async () => await says(0) === PHONE('/m/site'));
    const narrow = await width();
    await key(); await until(() => computer(0, '/site'));
    ok(narrow === 430 && await width() === 900, 'and the width comes back');
    await key(); await until(async () => await says(0) === PHONE('/m/site'));
    await app.M('w.win.setBounds({ ...w.win.getBounds(), width: 520 });');
    await key(); await until(() => computer(0, '/site'));
    ok(await width() === 520, "unless it was resized meanwhile");
    await app.M('w.win.setBounds({ ...w.win.getBounds(), width: 560 });');
    await key(); await until(async () => await says(0) === PHONE('/m/site'));
    ok(await width() === 560, 'a small window keeps its width');
    ok(await app.M(`return w.wc.debugger.isAttached();`) && (await key(), await until(() => computer(0, '/site')), !await app.M(`return w.wc.debugger.isAttached();`)), 'nothing stays attached to the page');
    await app.M('w.newPrivateTab();'); await key();
    await app.M('await w.wc.loadURL(arg);', U('/secret'));
    ok(await app.M('return w.tab.secret;') && JSON.parse(await app.M('return w.wc.executeJavaScript("JSON.stringify([navigator.userAgentData.mobile, /Mobile/.test(navigator.userAgent)])");')).every(Boolean), 'private tabs can show them too');
  } catch (e) { ok(false, e.stack); }
  over = true;
  await app.close().catch(() => {});
  server.close();
  for (const d of [userData, noHelpers]) fs.rmSync(d, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
