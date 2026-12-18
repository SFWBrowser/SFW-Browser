// Report a Problem in the real app, against a local stub of the report service: the tab bar menu and Settings open it,
// a send carries the right JSON, the answers 200, 503 and no network each show the right result, the GitHub button
// opens the filled-in issue form (caught, not opened), and panic hides the window.
// Run: npm run test:report   (PLAYWRIGHT=<path to the playwright package> if it isn't installed here; SHOTS=<folder> for screenshots)
// Network: only 127.0.0.1; every other host fails to resolve.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');

const DIR = path.join(__dirname, '..');
const VERSION = require(path.join(DIR, 'package.json')).version;
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  return f();
}

// The page to report from, and the report service: its answer is set by `answer`.
let answer = 'ok';
const received = [];
const server = http.createServer((req, res) => {
  if (req.url === '/api/report' && req.method === 'POST') {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      received.push({ type: req.headers['content-type'], body: JSON.parse(body) });
      const [status, reply] = answer === 'ok' ? [200, { ok: true }] : answer === 'busy' ? [429, { ok: false, error: 'busy' }]
        : [503, { ok: false, error: 'mail-not-configured' }];
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>Video</title><body style="font:16px sans-serif">A video page</body>');
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const PORT = server.address().port, PAGE = `http://127.0.0.1:${PORT}/watch?v=1`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-report-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, panicShortcut: 'Alt+Shift+Z', vpn: 'off', adblock: false }));
  const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')),
    args: [DIR, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', PAGE],
    env: localEnv(userData, { SFWB_REPORT_URL: `http://127.0.0.1:${PORT}/api/report` }) });
  const M = (fn, arg) => app.evaluate(fn, arg);
  const MAIN = path.join(DIR, 'main.js');
  const reportWin = `BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('sfwb://report'))`;
  const R = code => M(new Function('electron', 'arg', `const { BrowserWindow } = electron; return ${reportWin}.webContents.executeJavaScript(arg, true);`), code);
  const visible = () => M(new Function('electron', `const { BrowserWindow } = electron; const w = ${reportWin}; return w ? w.isVisible() : null;`));
  const shot = async name => {
    if (!process.env.SHOTS) return;
    await sleep(300);
    const png = await M(new Function('electron', `const { BrowserWindow } = electron; return ${reportWin}.webContents.capturePage().then(i => i.toPNG().toString('base64'));`));
    fs.writeFileSync(path.join(process.env.SHOTS, `electron-${theme}-${name}.png`), Buffer.from(png, 'base64'));
  };
  const state = () => R(`({ send: !send.disabled, count: count.textContent, info: info.textContent, page: page.textContent, box: !includePage.disabled,
    form: !form.inert, result: !document.getElementById('result').hidden, title: resultTitle.textContent, text: resultText.textContent,
    first: first.textContent, second: second.textContent, message: message.value })`);
  const typeIn = (id, v) => R(`{ const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input')); }`);
  let theme = 'light';
  // The report window's page, through Playwright, to show it in light or dark.
  const setTheme = async t => {
    theme = t;
    const p = await until(() => app.windows().find(w => w.url().startsWith('sfwb://report')));
    await p.emulateMedia({ colorScheme: t });
    ok(await R(`matchMedia('(prefers-color-scheme: dark)').matches`) === (t === 'dark'), 'shown in ' + t);
  };

  // The GitHub button's target is caught instead of opened; the tab bar menu is caught instead of shown.
  await M(({ shell, Menu }) => {
    global.opened = [];
    shell.openExternal = async u => { global.opened.push(u); };
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = t => { if (t.some(i => i.label === 'New Tab')) { global.tabMenu = t; return { popup() {} }; } return build(t); };
  });
  await until(() => M(({ webContents }, u) => webContents.getAllWebContents().some(w => w.getURL() === u && !w.isLoading()), PAGE));

  // From the tab bar menu, next to Settings.
  await M(({ webContents }) => webContents.getAllWebContents().find(w => w.getURL().startsWith('sfwb://bar')).executeJavaScript("sfwb.invoke('tabMenu')"));
  const labels = await until(() => M(() => global.tabMenu?.map(i => i.label)));
  ok(labels?.indexOf('Report a Problem…') === labels?.indexOf('Settings…') + 1, 'the tab bar menu has Report a Problem… after Settings…');
  await M(() => global.tabMenu.find(i => i.label === 'Report a Problem…').click());
  let s = await until(() => state());
  ok(s && !s.send && /At least 10 characters/.test(s.count), 'it opens with Send off until there are 10 characters');
  const OS = await M((_, f) => process.mainModule.require(f).osLabel(process.platform, process.getSystemVersion(), process.arch), path.join(DIR, 'lib.js'));
  ok(s.info === `Also sent: SFW Browser ${VERSION}, ${OS}`, 'version and system shown: ' + s.info);
  ok(s.page === PAGE && s.box, 'the page address is offered: ' + s.page);
  await setTheme('light');
  await shot('empty');
  await typeIn('message', 'Short');
  ok(!(await state()).send, 'under 10 characters: Send stays off');
  await typeIn('message', 'The video freezes after a minute in fill-window mode, but the sound goes on.');
  await typeIn('email', 'me@example');
  ok(!(await state()).send, 'a malformed email keeps Send off');
  await typeIn('email', 'me@example.com');
  await R('includePage.checked = true');
  ok((await state()).send, 'Send on with a message and a good email');
  await shot('filled');
  await setTheme('dark');
  await shot('filled');

  // 200: the JSON, then the thank-you with "Report on GitHub too".
  await R('send.click()');
  s = await until(async () => { const x = await state(); return x.result && x; });
  ok(received.length === 1 && received[0].type === 'application/json', 'one JSON POST reached the service');
  const b = received[0]?.body || {};
  ok(b.message === 'The video freezes after a minute in fill-window mode, but the sound goes on.' && b.email === 'me@example.com' && b.source === 'app'
    && b.version === VERSION && b.os === OS && b.page === PAGE && b.website === '' && Object.keys(b).length === 7,
    'the body: ' + JSON.stringify(b));
  ok(s.title === 'Thanks, your report was sent' && s.first === 'Okay' && s.second === 'Report on GitHub too', 'success: Okay and Report on GitHub too');
  await shot('sent');
  await R('second.click()');
  const gh = await until(() => M(() => global.opened[0]));
  const q = new URL(gh || 'x:').searchParams;
  ok(gh?.startsWith('https://github.com/SFWBrowser/SFW-Browser/issues/new?template=problem.yml&') && q.get('what') === b.message && q.get('version') === VERSION
    && q.get('os') === b.os && q.get('source') === 'app' && q.get('title') === b.message.slice(0, 60), 'GitHub too opens the filled-in issue form');
  ok(await until(async () => await visible() === null), 'and the window closes');

  // From Settings; 503: the failure, panic hides it, Close keeps the message.
  await M(({ webContents }) => webContents.getAllWebContents().find(w => w.getURL().startsWith('sfwb://bar')).executeJavaScript("sfwb.invoke('openSettings')"));
  const settings = `BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('sfwb://settings'))`;
  await until(() => M(new Function('electron', `const { BrowserWindow } = electron; const w = ${settings}; return w && !w.webContents.isLoading();`)));
  await M(new Function('electron', `const { BrowserWindow } = electron; return ${settings}.webContents.executeJavaScript("document.getElementById('report').click()");`));
  s = await until(() => state());
  ok(s && s.form && s.message === '', 'Settings opens it too, with the sent message cleared');
  answer = 'mail';
  await typeIn('message', 'Bookmarks bar disappears after restart.');
  await R('send.click()');
  s = await until(async () => { const x = await state(); return x.result && x; });
  ok(s.title === "Your report couldn't be sent" && /isn't set up/.test(s.text) && s.first === 'Report on GitHub' && s.second === 'Close', '503: ' + s.text);
  ok(received.at(-1)?.body.page === undefined && received.at(-1)?.body.email === undefined, 'no page address unless ticked, no email unless given');
  await setTheme('dark');
  await shot('failed');
  await setTheme('light');
  await shot('failed');
  await M((_, f) => process.mainModule.require(f).togglePanic(), MAIN);
  ok(await until(async () => await visible() === false), 'panic hides the report window');
  await M((_, f) => process.mainModule.require(f).togglePanic(), MAIN);
  ok(await until(() => visible()), 'panic again brings it back');
  await R('second.click()');
  s = await state();
  ok(s.form && !s.result && s.message === 'Bookmarks bar disappears after restart.', 'Close goes back to the form with the message kept');

  // 429 busy: the daily cap for everyone; GitHub is offered.
  answer = 'busy';
  await R('send.click()');
  s = await until(async () => { const x = await state(); return x.result && x; });
  ok(/busy today/.test(s.text) && s.first === 'Report on GitHub', '429 busy: ' + s.text);
  await R('second.click()');

  // No network: the failure; "Report on GitHub" opens the form and closes the window.
  server.close(); server.closeAllConnections();
  await R('send.click()');
  s = await until(async () => { const x = await state(); return x.result && x; }, 20000);
  ok(/couldn't be reached/.test(s.text), 'no answer: ' + s.text);
  await shot('offline');
  await R('first.click()');
  ok(await until(() => M(() => global.opened.length === 2)), 'Report on GitHub opens the issue form');
  ok(await until(async () => await visible() === null), 'and the window closes');

  await app.close();
  fs.rmSync(userData, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
