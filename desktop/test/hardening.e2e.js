// Security, reliability and accessibility fixes, end to end: site permissions, the VPN holding pages while its tunnel is
// down (and the pages and ready panic cover loading once it's off), no media session, a corrupt file kept aside, title
// changes not rewriting files, Ctrl+Alt shortcuts, panic (double press, a shortcut the system won't take), the toolbar
// staying while the keyboard is in it, tabs for screen readers, Escape in the star panel and the report window, the
// first-launch import, Settings labels, and the session of the last window only.
// Run: npm run test:hardening   (PLAYWRIGHT=<path to the playwright package> if it isn't installed here)
// Network: only 127.0.0.1 (cover.test is mapped to it); every other host fails to resolve. The VPN's helpers point at
// an empty folder, so it fails at once without contacting anything.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');

const DIR = path.join(__dirname, '..');
const MAIN = path.join(DIR, 'main.js'), VPN = path.join(DIR, 'vpn.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}

const PAGES = {
  '/page.html': '<title>Page</title>A page',
  '/cover.html': '<title>Cover</title>The cover',
  '/a.html': '<title>Page A</title>Page A',
  '/b.html': '<title>Page B</title>Page B',
  // A title that keeps changing, as counters and tickers do.
  '/title.html': '<title>0</title><script>let n = 0; const t = setInterval(() => { document.title = String(++n); if (n > 60) clearInterval(t); }, 50);</script>',
};
const server = http.createServer((req, res) => {
  const body = PAGES[req.url.split('?')[0]];
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' });
  res.end(body ? '<!doctype html>' + body : '');
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const PORT = server.address().port, U = p => `http://127.0.0.1:${PORT}${p}`, C = p => `http://cover.test:${PORT}${p}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-hardening-'));
  const noHelpers = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-nohelpers-'));
  const readJSON = n => JSON.parse(fs.readFileSync(path.join(userData, n), 'utf8'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, panicShortcut: 'Alt+Shift+Z',
    vpn: 'warp', dns: 'system', adblock: false, panicAction: 'cover', coverKind: 'site', coverSite: C('/cover.html'), keepReady: true,
    opacity: 0.5, minOpacity: 0.3 }));
  fs.writeFileSync(path.join(userData, 'history.json'), '[{"url": "https://exa');   // cut short
  const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')),
    args: [DIR, '--host-resolver-rules=MAP cover.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', C('/page.html'), U('/a.html')],
    env: localEnv(userData, { SFWB_HELPERS: noHelpers, SFWB_LISTS: U('/none.txt') }) });
  const M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow, session, globalShortcut, webContents } = electron;
    const main = process.mainModule.require(${JSON.stringify(MAIN)}), vpn = process.mainModule.require(${JSON.stringify(VPN)});
    const w = main.wins()[0], page = name => BrowserWindow.getAllWindows().find(b => b.webContents.getURL().startsWith('sfwb://' + name));
    return (async () => { ${body} })();`), arg);
  const bar = code => M('return w.bar.webContents.executeJavaScript(arg, true);', code);
  const tab = (code, i = 0) => M(`return w.tabs[${i}].webContents.executeJavaScript(arg, true);`, code);
  const inPage = (name, code) => M(`const p = page(${JSON.stringify(name)}); return p && p.webContents.executeJavaScript(arg, true);`, code);
  const keyTo = (target, keyCode, modifiers = []) => M(`const wc = ${target};
    wc.sendInputEvent({ type: 'keyDown', keyCode: arg.k, modifiers: arg.m }); wc.sendInputEvent({ type: 'keyUp', keyCode: arg.k, modifiers: arg.m });`, { k: keyCode, m: modifiers });

  await until(() => M('return !!w && w.tabs.length === 2;'), 15000);

  // A corrupt file is kept aside, not overwritten.
  const corrupt = fs.readdirSync(userData).filter(f => /^history\.json\.corrupt-\d+$/.test(f));
  ok(corrupt.length === 1 && fs.readFileSync(path.join(userData, corrupt[0]), 'utf8').startsWith('[{"url"'), 'a history.json that does not parse is kept as ' + corrupt[0]);

  // No media session: the system's media controls never see the video's title.
  const features = await M('return electron.app.commandLine.getSwitchValue("disable-features");');
  ok(/HardwareMediaKeyHandling/.test(features) && /MediaSessionService/.test(features), 'the media session is turned off: ' + features);

  // The VPN can't start: pages are held, not sent around it.
  ok(await until(() => M('return vpn.status().startsWith("Not connected");')), 'the VPN fails (no helpers): ' + await M('return vpn.status();'));
  ok(/127\.0\.0\.1:9/.test(await M('return session.defaultSession.resolveProxy("https://example.com/");')), 'pages go to the holding proxy, not direct');
  ok(await until(() => M('return !!w.tabs[0].webContents.failedLoad;')), 'so a page on another host fails instead of loading around the VPN');
  ok(await until(() => M('return !!w.readyCover && !!w.readyCover.webContents.failedLoad;')), 'and so does the ready panic cover');
  await M('w.pushState();');
  const shield = await until(async () => { const s = await bar('({ down: shield.classList.contains("down"), tip: shield.title })'); return s.down && s; });
  ok(shield && /VPN isn't connected: pages wait/.test(shield.tip), 'the shield turns red and says the pages wait: ' + shield?.tip);
  ok((await bar('sfwb.invoke("settings")')).vpnDown === true, 'Settings and the shield panel learn the VPN is down (they show Retry)');
  await bar('shield.click()');
  ok(await until(() => bar('!vpnRetry.hidden && /Pages wait until the VPN connects/.test(vpnStatus.textContent)')), 'the shield panel shows the status and Retry');
  ok(await bar('[...vpnMode.options].map(o => o.textContent).join("|")') === 'Cloudflare WARP|Tor|Off'
    && await bar('[...dnsMode.options][0].textContent') === 'Off', 'VPN and DNS both say Off for off');
  await bar('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  await bar('sfwb.invoke("set", "vpn", "off")');
  ok(await until(async () => await M('return session.defaultSession.resolveProxy("https://example.com/");') === 'DIRECT'), 'with the VPN turned off, pages go direct');
  ok(await until(() => M('return w.tabs[0].webContents.getTitle() === "Page" && !w.tabs[0].webContents.failedLoad;')), 'and the held page loads again');
  ok(await until(() => M('return w.readyCover.webContents.getTitle() === "Cover";')), 'and so does the ready panic cover');
  ok(await until(async () => !(await bar('shield.classList.contains("down")'))), 'the shield is no longer red');

  // Sites get no permissions beyond fullscreen and clipboard writes, and no prompts.
  const perms = await tab(`(async () => {
    const q = async n => { try { return (await navigator.permissions.query({ name: n })).state; } catch (e) { return 'error'; } };
    return { notify: await Notification.requestPermission(), geo: await q('geolocation'), camera: await q('camera'), mic: await q('microphone'), read: await q('clipboard-read') };
  })()`, 1);
  ok(Object.values(perms).every(v => v === 'denied'), 'notifications, location, camera, microphone and clipboard reading are denied: ' + JSON.stringify(perms));

  // A title that keeps changing doesn't rewrite the history and settings files each time.
  await M(`const fs = process.mainModule.require('node:fs'), write = fs.writeFileSync;
    global.writes = [];
    fs.writeFileSync = function (f, ...a) { global.writes.push(String(f)); return write.call(this, f, ...a); };`);
  await tab(`location.href = ${JSON.stringify(U('/title.html'))}`, 1);
  await sleep(3200);
  const writes = await M('return global.writes.map(f => f.split(/[\\\\/]/).pop());');
  const count = n => writes.filter(f => f === n + '.tmp').length;
  ok(await M('return w.tabs[1].webContents.getTitle();') > '20', 'the page changed its title many times: ' + await M('return w.tabs[1].webContents.getTitle();'));
  ok(count('history.json') <= 1 && count('settings.json') <= 1, `history.json written ${count('history.json')} times, settings.json ${count('settings.json')} times`);

  // Ctrl+Alt+Up and Down change the opacity, Ctrl+Alt+T keeps the window on top.
  await M('w.select(1); w.setOpacity(0.5);');
  await keyTo('w.wc', 'Up', ['control', 'alt']);
  ok(await until(async () => Math.abs(await M('return w.win.getOpacity();') - 0.6) < 0.01), 'Ctrl+Alt+Up: more opaque');
  await keyTo('w.wc', 'Down', ['control', 'alt']);
  await keyTo('w.wc', 'Down', ['control', 'alt']);
  ok(await until(async () => Math.abs(await M('return w.win.getOpacity();') - 0.4) < 0.01), 'Ctrl+Alt+Down: more transparent');
  await keyTo('w.wc', 'T', ['control', 'alt']);
  ok(await until(() => M('return w.win.isAlwaysOnTop();')), 'Ctrl+Alt+T: keep on top');
  await keyTo('w.wc', 'T', ['control', 'alt']);
  ok(await until(async () => !(await M('return w.win.isAlwaysOnTop();'))), 'Ctrl+Alt+T again: not on top');
  await M('w.setOpacity(1);');

  // Tabs for screen readers and the keyboard, with close buttons big enough to hit.
  const tabs = await bar(`(() => { const t = [...document.querySelectorAll('#tabs [role=tab]')], b = t[1]?.querySelector('button').getBoundingClientRect();
    return { list: tabs.getAttribute('role'), n: t.length, sel: t.map(x => x.getAttribute('aria-selected')).join(), stops: t.map(x => x.tabIndex).join(),
      close: t[1]?.querySelector('button').getAttribute('aria-label'), w: b?.width, h: b?.height }; })()`);
  ok(tabs.list === 'tablist' && tabs.n === 2 && tabs.sel === 'false,true' && tabs.stops === '-1,0', 'a tab list, the selected tab marked and the one tab stop: ' + JSON.stringify(tabs));
  ok(/^Close \d+$/.test(tabs.close) && tabs.w >= 24 && tabs.h >= 24, `close buttons are named for their tab and ${tabs.w}x${tabs.h} px: ${tabs.close}`);

  // The toolbar stays while the keyboard is in it, and hides after a mouse click on a button.
  await M('w.win.focus(); w.focusAddress();');
  await until(() => bar('document.activeElement === url'));
  await keyTo('w.bar.webContents', 'Tab');
  ok(await until(() => bar('document.activeElement !== url && document.activeElement !== document.body')), 'Tab moves on from the address field');
  ok(await until(() => M('return w.barBusy;')), 'the toolbar counts as in use while a button has keyboard focus');
  await M('w.hideBar();');
  ok(await M('return w.barShown;'), 'so it does not hide');
  await bar('document.activeElement.blur()');
  ok(await until(async () => !(await M('return w.barBusy;'))), 'once focus leaves, it is free to hide');
  await M('w.hideBar();');

  // Escape in the star panel keeps the edits, as on macOS.
  await M('w.starPanel();');
  ok(await until(() => bar('!starPanel.hidden && document.activeElement === bmName')), 'the star panel opens');
  await bar('bmName.value = "Kept by Escape"; document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  ok(await until(async () => (await bar('sfwb.invoke("bookmarks")')).children.some(b => b.title === 'Kept by Escape')), 'Escape saves the new name');

  // Escape in the report window doesn't throw away what was typed.
  await bar('sfwb.invoke("openReport")');
  await until(() => inPage('report', '!!message'));
  await inPage('report', 'message.value = "Something broke while watching"; window.confirm = () => false; document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  await sleep(500);
  ok(await inPage('report', 'message.value') === 'Something broke while watching', 'Escape with a typed report asks first, and Cancel there keeps it');
  await inPage('report', 'window.confirm = () => true; document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  ok(await until(async () => !(await M('return !!page("report");'))), 'confirming closes it');

  // The first-launch import: the brand look, and passwords only when ticked.
  await bar('sfwb.invoke("openImport")');
  await until(() => inPage('import', '!!kinds'));
  await M('page("import").webContents.loadURL("sfwb://import?first=1");');
  await until(() => inPage('import', 'location.search === "?first=1" && document.readyState === "complete"'));
  await sleep(300);
  const imp = await inPage('import', `sources = [{ name: 'Test', unsupported: {} }]; browser.innerHTML = ''; browser.add(new Option('Test')); refresh();
    ({ brand: document.body.classList.contains('brand'), mascot: !!document.querySelector('.brand-head .mascot'),
      ticked: [...kinds.querySelectorAll('input')].filter(b => b.checked).map(b => b.value).join() })`);
  ok(imp.brand && imp.mascot, 'the import window has the brand look of Settings and the report window');
  ok(imp.ticked === 'bookmarks,history,cookies', 'on first launch everything but passwords is ticked: ' + imp.ticked);
  await M('page("import").close();');

  // Settings: every list has a name; the cover website is saved when it's done, not per keystroke.
  await bar('sfwb.invoke("openSettings")');
  await until(() => inPage('settings', '!!document.getElementById("key")?.options.length'));
  const names = await inPage('settings', `['minOpacity', 'vpn', 'dns', 'key', 'coverKind', 'coverSite'].map(id => {
    const e = document.getElementById(id), by = e.getAttribute('aria-labelledby');
    return id + '=' + (by ? document.getElementById(by).textContent : e.getAttribute('aria-label') || ''); })`);
  ok(names.every(n => /=\S/.test(n)), 'every list and field in Settings has an accessible name: ' + names.join(', '));
  ok(/Off: no VPN/.test(await inPage('settings', 'vpn.innerText')) && /Off: your network's DNS/.test(await inPage('settings', 'dns.innerText')), 'off is worded the same for VPN and DNS');
  ok(/click the shield in the toolbar and\s+switch the site off/.test(await inPage('settings', 'document.body.innerText')), 'the ad blocker note describes the shield panel');
  await inPage('settings', 'coverSite.value = "example.org"; coverSite.dispatchEvent(new Event("input"))');
  await sleep(800);
  ok(readJSON('settings.json').coverSite === C('/cover.html'), 'typing in the cover website field saves nothing yet');
  await inPage('settings', 'coverSite.dispatchEvent(new Event("change"))');
  ok(await until(() => readJSON('settings.json').coverSite === 'https://example.org'), 'finishing it saves it');
  await inPage('settings', `coverSite.value = ${JSON.stringify(C('/cover.html'))}; coverSite.dispatchEvent(new Event("change"))`);

  // Panic: a second press within the minimize delay doesn't leave the window minimized.
  await bar('sfwb.invoke("set", "panicAction", "minimize")');
  await M('main.togglePanic(); main.togglePanic();');
  await sleep(400);
  ok(!(await M('return w.win.isMinimized() || main.panicked();')), 'panic and back at once: not minimized afterwards');

  // A panic shortcut the system won't take: Settings says so, and it still works inside the browser.
  await bar('sfwb.invoke("set", "panicAction", "cover")');
  await M('globalShortcut.register = () => false;');
  await inPage('settings', 'loadKeys()');
  const note = await until(() => inPage('settings', '!keyFailed.hidden && keyFailed.textContent'));
  ok(/wouldn't take Alt\+Shift\+Z/.test(note || ''), 'Settings shows the shortcut was refused: ' + note);
  await M('w.win.focus(); w.wc.focus();');
  await keyTo('w.wc', 'Z', ['alt', 'shift']);
  ok(await until(() => M('return main.panicked() && !!w.cover;')), 'pressing it in a page panics');
  await keyTo('w.cover.webContents', 'Z', ['alt', 'shift']);
  await sleep(100);
  ok(await M('return main.panicked();'), 'a second press within 300 ms is ignored');
  await sleep(400);
  await keyTo('w.cover.webContents', 'Z', ['alt', 'shift']);
  ok(await until(async () => !(await M('return main.panicked();'))), 'a later press on the cover brings everything back');
  await M('page("settings")?.close();');

  // Only the last window's tabs are saved as the session.
  await sleep(600);
  const session = readJSON('settings.json').lastTabs;
  ok(JSON.stringify(session) === JSON.stringify([C('/page.html'), U('/title.html')]), 'the session holds this window\'s tabs: ' + JSON.stringify(session));
  await keyTo('w.wc', 'N', ['control']);
  ok(await until(() => M('return main.wins().length === 2;')), 'Ctrl+N opens a second window');
  await M(`main.wins()[1].wc.loadURL(${JSON.stringify(U('/b.html'))});`);
  await sleep(1000);
  ok(JSON.stringify(readJSON('settings.json').lastTabs) === JSON.stringify(session), 'a second window does not replace the saved session');
  await M('main.wins()[1].win.close();');
  await sleep(800);
  ok(JSON.stringify(readJSON('settings.json').lastTabs) === JSON.stringify(session), 'nor does closing it');
  await M('w.closeTab(0);');
  await sleep(800);
  ok(JSON.stringify(readJSON('settings.json').lastTabs) === JSON.stringify([U('/title.html')]), 'the last window still saves its changes');

  await app.close();
  server.close();
  for (const d of [userData, noHelpers]) fs.rmSync(d, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
