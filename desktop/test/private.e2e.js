// Private tabs, end to end: their own cookies in memory, no history, session or reopening, the VPN's route from the first
// page, the ad blocker, pop-ups, and closing with the panic key. Run: npm run test:private. Network: only 127.0.0.1.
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
const server = http.createServer((q, r) => {
  asked.push(q.url);
  const u = new URL(q.url, 'http://x');
  r.writeHead(200, { 'content-type': 'text/html', ...(u.pathname === '/set' && { 'set-cookie': `who=${u.search.slice(1)}; Path=/; Max-Age=9999` }) });
  r.end(u.pathname === '/list.txt' ? '||127.0.0.1^*/advert.js\n' : `<!doctype html><title>Page</title><body>cookies: ${q.headers.cookie || 'none'}`);
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const U = p => `http://127.0.0.1:${server.address().port}${p}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-private-'));
  const noHelpers = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-nohelpers-'));
  const file = n => { try { return fs.readFileSync(path.join(userData, n), 'utf8'); } catch { return ''; } };
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, vpn: 'off', dns: 'system', adblock: true, panicAction: 'cover', coverKind: 'site', coverSite: U('/cover') }));
  const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')), args: [DIR, U('/set?normal')],
    env: localEnv(userData, { SFWB_HELPERS: noHelpers, SFWB_LISTS: U('/list.txt') }) });
  let said = '', over = false;
  app.process().stderr.on('data', d => { said = (said + d).slice(-3000); });
  app.process().on('exit', (code, signal) => { if (!over) ok(false, `the browser died: ${code ?? signal}\n${said}`); });
  const M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const main = process.mainModule.require(${JSON.stringify(path.join(DIR, 'main.js'))}),
    adblock = process.mainModule.require(${JSON.stringify(path.join(DIR, 'adblock.js'))});
    const w = main.wins()[0], hidden = () => w.tabs.filter(t => t.secret); return (async () => { ${body} })();`), arg);
  const page = (i, code) => M(`return w.tabs[${i}].webContents.executeJavaScript(arg, true);`, code);
  const go = async (i, p) => { await M(`await w.tabs[${i}].webContents.loadURL(arg);`, U(p)); return page(i, 'document.body.innerText'); };
  try {
    ok(await until(() => page(0, 'document.title === "Page"'), 15000), 'a normal tab has a cookie');
    await M('w.newPrivateTab();');
    ok(await M('return w.tabs.length === 2 && w.tab.secret && w.tabTitle(w.tab) === "Private Tab";'), 'a private tab opens next to it');
    ok(await until(() => M('return w.bar.webContents.executeJavaScript(`document.querySelectorAll(".tab.secret.sel").length === 1 && document.getElementById("url").placeholder.startsWith("Private tab")`);')), 'and looks it');
    ok(await go(1, '/secret') === 'cookies: none', "it doesn't see the other tab's cookies");
    await go(1, '/set?hidden');
    ok(await go(1, '/show') === 'cookies: who=hidden', "it keeps its own while it's open");
    ok(await go(0, '/show') === 'cookies: who=normal', "and the other tab doesn't see them");
    ok(await M('return !hidden()[0].webContents.session.isPersistent();'), 'in memory only');
    await page(1, 'window.open("/popup"); 1');
    ok(await until(() => M('return hidden().length === 2 && hidden()[1].webContents.getURL().endsWith("/popup");')), "a page's pop-up is private too");
    ok(await until(() => page(2, 'document.body.innerText === "cookies: who=hidden"')), 'with the same cookies');
    ok(await until(() => M('return adblock.ready();')), 'the ad blocker has its list');
    await page(1, 'fetch("/advert.js").catch(() => 0)'); await page(1, 'fetch("/fine.js").then(() => 1)');
    ok(asked.includes('/fine.js') && !asked.includes('/advert.js'), 'and blocks in private tabs');

    // The VPN chosen but down: held like the other tabs, also in a private tab opened then.
    // Seen from how a page fails: at the VPN's dead end, or (direct) at the name, which these tests don't resolve.
    const failsAt = () => M('return hidden()[0].webContents.loadURL("http://example.com/leak").then(() => "loaded", e => e.code);');
    const held = async () => await failsAt() === 'ERR_PROXY_CONNECTION_FAILED', direct = async () => await failsAt() === 'ERR_NAME_NOT_RESOLVED';
    await M('await w.bar.webContents.executeJavaScript(`sfwb.invoke("set", "vpn", "warp")`);');
    ok(await until(held), 'VPN down: private tabs are held too');
    await M('w.closePrivateTabs();');
    ok(await M('return w.tabs.length === 1;'), 'closed');
    const first = await M(`w.addTab(arg, true, 1, false, true);
      return new Promise(r => hidden()[0].webContents.once('did-fail-load', (_e, code, name) => r(name)));`, 'http://example.com/leak');
    ok(first === 'ERR_PROXY_CONNECTION_FAILED', 'one opened then is held from its first page');
    await M('await w.bar.webContents.executeJavaScript(`sfwb.invoke("set", "vpn", "off")`);');
    ok(await until(direct), 'VPN off: released');
    ok(await until(async () => await go(1, '/show') === 'cookies: none'), 'after the last one closed, a new one starts empty');

    // The panic key, with "Close private tabs too".
    await M('main.togglePanic();');
    ok(await M('return hidden().length === 1;'), 'the panic key leaves them by default');
    await M('main.togglePanic();');
    await M('await w.bar.webContents.executeJavaScript(`sfwb.invoke("set", "panicClosesPrivate", true)`);');
    await M('main.togglePanic();');
    ok(await M('return hidden().length === 0 && w.tabs.length === 1 && !!w.cover;'), 'and closes them when asked to');
    await M('main.togglePanic();');
    await M('w.newPrivateTab(); w.closeTab(0); w.closePrivateTabs();');
    ok(await M('return w.tabs.length === 1 && !w.tab.secret;'), 'with only private tabs, closing them leaves an empty tab');
  } catch (e) { ok(false, 'threw: ' + e.message.split('\n')[0]); }
  over = true;
  await app.close().catch(() => {});
  const kept = file('history.json') + file('settings.json');
  ok(kept.includes('/set?normal') && !/\/secret|\/popup|hidden|leak/.test(kept), 'nothing of theirs in the history or the saved session');
  server.close();
  for (const d of [userData, noHelpers]) fs.rmSync(d, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
