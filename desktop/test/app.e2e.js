// Runs the real app through Playwright and checks it from the main process and the pages: first launch, tabs,
// shortcuts, address bar completion, find, bookmarks (the star, the bar, drag and drop, the manager), history, zoom, fill window, opacity, keep on top, the ad blocker
// and its allow list, downloads, login autofill, the hover toolbar, panic, and that settings and tabs survive a restart.
// Maximizing and the restored opacity need shown windows: SFWB_SHOW=1 (see env.js), in the App test workflow.
// Run: npm run test:app   (PLAYWRIGHT=<path to the playwright package> if it isn't installed here)
// Network: only 127.0.0.1 and localhost (see env.js).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');
const localEnv = require('./env');

const DIR = path.join(__dirname, '..');
const TESTS = path.join(DIR, '..', 'tests');   // the macOS version's fixtures: player.html, inner.html, login.html
const isMac = process.platform === 'darwin';
const CTRL = 'control';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  return f();
}

// Fixture pages, on 127.0.0.1; "localhost" plays the ad server.
let PORT;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const page = (title, body) => `<!doctype html><title>${title}</title><body style="margin:20px;font:16px sans-serif">${body}</body>`;
const routes = {
  '/links.html': () => page('Links', `<p><a id="blank" href="/b.html" target="_blank">blank target</a></p><p><a id="bg" href="/c.html">background</a></p>
    <p><a id="dl" href="/file.bin">download</a></p><p><button id="okpop" onclick="window.open('/d.html')">pop</button>
    <button id="adpop" onclick="window.open('http://localhost:${PORT}/ad-popup.html')">ad pop</button></p>`),
  '/b.html': () => page('Page B', 'B'), '/c.html': () => page('Page C', 'C'), '/d.html': () => page('Page D', 'D'),
  '/ads.html': () => page('Ads', `<div class="ad-banner">AD</div><img id="img" src="http://localhost:${PORT}/ad.png" onload="window.loaded=1" onerror="window.failed=1">`),
  '/list.txt': () => '! test list\n||localhost^\n##.ad-banner\n',
};
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/ad.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
  if (u === '/file.bin') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="file.bin"' }); return res.end('x'.repeat(5000)); }
  if (routes[u]) { res.writeHead(200, { 'content-type': u.endsWith('.txt') ? 'text/plain' : 'text/html' }); return res.end(routes[u]()); }
  const f = path.join(TESTS, path.basename(u));
  if (fs.existsSync(f)) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(fs.readFileSync(f)); }
  res.writeHead(404); res.end();
});

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-e2e-'));
const downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-dl-'));
// A first launch in every other way, but with the VPN off: here it could only fail (see env.js), and downloads would wait for it.
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ vpn: 'off' }));
const readJSON = name => { try { return JSON.parse(fs.readFileSync(path.join(userData, name), 'utf8')); } catch { return null; } };
let app;

async function launch(urls) {
  app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')), args: [DIR, ...urls],
    env: localEnv(userData, { SFWB_LISTS: `http://127.0.0.1:${PORT}/list.txt`, SFWB_DOWNLOADS: downloadsDir }) });
  app.process().stderr.on('data', d => { if (/Error|error:/.test(d) && !/gpu|GPU|VSync|Debugger/.test(d)) process.stderr.write(String(d)); });
  await app.evaluate(({ app }, dir) => app.setPath('downloads', dir), downloadsDir);
}

// Helpers that run in the main process. The browser window is the first one that isn't a page window.
const M = (fn, arg) => app.evaluate(fn, arg);
const FIND = `const win = BaseWindow.getAllWindows().filter(w => !(w instanceof BrowserWindow))[0];
  const kids = win.contentView.children, tab = kids[0].webContents;
  // The toolbar leaves the window's views while hidden; main.js hands it to the test.
  const view = n => kids.find(v => v.webContents.getURL().startsWith('sfwb://' + n))
    || (n === 'bar' ? process.mainModule.require(${JSON.stringify(require('path').join(__dirname, '..', 'main.js'))}).bars()[0] : undefined);`;
const inMain = body => M(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow, webContents } = electron; ${FIND} return (async () => { ${body} })();`));
/** Runs code in the current tab ('tab'), the toolbar ('bar') or the find bar ('find'). */
const js = (where, code) => M(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow } = electron; ${FIND}
  const wc = arg[0] === 'tab' ? tab : view(arg[0]).webContents; return wc.executeJavaScript(arg[1], true);`), [where, code]);
const key = (where, keyCode, modifiers = []) => M(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow } = electron; ${FIND}
  const wc = arg[0] === 'tab' ? tab : view(arg[0]).webContents, [, k, m] = arg;
  wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m });
  if (k.length === 1 && !m.some(x => x !== 'shift')) wc.sendInputEvent({ type: 'char', keyCode: k, modifiers: m });
  wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m });`), [where, keyCode, modifiers]);
const type = async (where, text) => { for (const ch of text) await key(where, ch); };
// After two frames: a tab that was just shown loses input sent before it has drawn.
const click = (sel, modifiers = [], button = 'left') => M(new Function('electron', 'arg', `const { BaseWindow, BrowserWindow } = electron; ${FIND}
  const [sel, modifiers, button] = arg;
  return tab.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => 0)').then(() => tab.executeJavaScript('(' + (s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }) + ')(' + JSON.stringify(sel) + ')'))
    .then(([x, y]) => { for (const type of ['mouseDown', 'mouseUp']) tab.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button, clickCount: 1, modifiers }); });`),
  [sel, modifiers, button]);
const state = () => inMain(`const bar = view('bar').webContents;
  const b = await bar.executeJavaScript('({ tabs: [...document.querySelectorAll(".tab")].map(t => t.textContent), sel: [...document.querySelectorAll(".tab")].findIndex(t => t.classList.contains("sel")), url: document.getElementById("url").value, focus: document.activeElement.id })');
  return { ...b, tabURL: tab.getURL(), bar: view('bar').getVisible(), find: view('find').getVisible(), opacity: win.getOpacity(), onTop: win.isAlwaysOnTop(),
    full: win.isFullScreen(), zoom: tab.getZoomFactor(), wins: BaseWindow.getAllWindows().filter(w => !(w instanceof BrowserWindow)).length,
    pages: BrowserWindow.getAllWindows().map(w => w.webContents.getURL()) };`);
const U = p => `http://127.0.0.1:${PORT}${p}`;
// main.js is already loaded, so this returns its exports without running it again.
/** Runs code in the Settings window. */
const settingsJS = code => M(({ BrowserWindow }, c) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('sfwb://settings')).webContents.executeJavaScript(c), code);
const panic = () => M((_, file) => process.mainModule.require(file).togglePanic(), path.join(DIR, 'main.js'));
const loaded = url => until(async () => (await state()).tabURL === url && !(await inMain('return tab.isLoading();')));

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  PORT = server.address().port;

  // First launch: the import offer, then the panic shortcut setup.
  await launch([U('/links.html')]);
  let s = await until(async () => { const x = await state(); return x.pages.length && x; });
  ok(s.pages.some(u => u.startsWith('sfwb://import/?first')), 'first launch offers to import from another browser');
  ok(await until(() => inMain(`return BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('document.getElementById("cancel").textContent')`)) === 'Not Now', 'with "Not Now" in place of Cancel');
  await inMain('BrowserWindow.getAllWindows()[0].close();');
  s = await until(async () => { const x = await state(); return x.pages.some(u => u.includes('settings/?first')) && x; });
  ok(s && s.pages.some(u => u.includes('settings/?first')), 'then the panic shortcut setup');
  const note = await until(() => inMain(`return BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('document.getElementById("freeNote").textContent')`));
  ok(/Checked on this computer: \d of 7 suggestions are free/.test(note), 'it checks which suggested shortcuts are free: ' + note);
  const keyOptions = await inMain(`return BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('[...document.querySelectorAll("#key option")].map(o => o.value)')`);
  ok(keyOptions.length > 0, 'suggested shortcuts: ' + keyOptions.join(', '));
  await inMain('BrowserWindow.getAllWindows()[0].close();');
  await sleep(700);
  ok(readJSON('settings.json')?.panicSetUp === true && !!readJSON('settings.json')?.panicShortcut, 'the setup is remembered with a shortcut: ' + readJSON('settings.json')?.panicShortcut);

  // Tabs and shortcuts.
  await loaded(U('/links.html'));
  s = await state();
  ok(s.tabs.length === 1 && s.tabs[0] === 'Links' && !s.bar, 'one tab, toolbar hidden');
  await key('tab', 'T', [CTRL]);
  s = await until(async () => { const x = await state(); return x.tabs.length === 2 && x.focus === 'url' && x; });
  ok(s && s.sel === 1 && s.bar, 'Ctrl+T opens a new tab and focuses the address field');
  await type('bar', '127');
  const typed = await until(async () => { const v = await js('bar', '[url.value, url.selectionStart, url.selectionEnd]'); return v[0] !== '127' && v; });
  ok(typed[0] === `127.0.0.1:${PORT}` && typed[1] === 3 && typed[2] === typed[0].length, 'the address field completes the site name inline: ' + typed[0]);
  await js('bar', `url.value = ${JSON.stringify(U('/b.html'))}`);
  await key('bar', 'Return');
  await loaded(U('/b.html'));
  ok((await state()).tabs[1] === 'Page B', 'Enter loads the address in the tab');
  await key('tab', 'W', [CTRL]);
  ok(await until(async () => (await state()).tabs.length === 1), 'Ctrl+W closes the tab');
  await key('tab', 'T', [CTRL, 'shift']);
  ok(await until(async () => { const x = await state(); return x.tabs.length === 2 && x.tabURL === U('/b.html'); }), 'Ctrl+Shift+T reopens it');
  await key('tab', 'Tab', [CTRL]);
  ok(await until(async () => (await state()).sel === 0), 'Ctrl+Tab goes to the next tab (wrapping)');
  await key('tab', 'Tab', [CTRL, 'shift']);
  ok(await until(async () => (await state()).sel === 1), 'Ctrl+Shift+Tab goes back');
  await key('tab', 'PageUp', [CTRL]);
  ok(await until(async () => (await state()).sel === 0), 'Ctrl+PageUp');
  await key('tab', '9', [CTRL]);
  ok(await until(async () => (await state()).sel === 1), 'Ctrl+9 goes to the last tab');
  await key('tab', '1', [CTRL]);
  ok(await until(async () => (await state()).sel === 0), 'Ctrl+1 goes to the first tab');

  // Links that open tabs.
  await click('#blank');
  ok(await until(async () => { const x = await state(); return x.tabs.length === 3 && x.sel === 1 && x.tabURL === U('/b.html'); }), 'target=_blank opens a tab next to this one, in front');
  await key('tab', '1', [CTRL]);
  await until(async () => (await state()).sel === 0);
  await click('#bg', [isMac ? 'meta' : CTRL]);
  ok(await until(async () => { const x = await state(); return x.tabs.length === 4 && x.sel === 0 && x.tabs[1] === 'Page C'; }), 'Ctrl+click opens a background tab');
  await click('#okpop');
  ok(await until(async () => { const x = await state(); return x.tabs.length === 5 && x.tabURL === U('/d.html'); }), 'window.open opens a tab');
  await js('tab', 'window.open("sfwb://settings")');
  await sleep(500);
  ok((await state()).tabs.length === 5, "websites can't open the browser's own pages");
  await js('bar', 'document.querySelectorAll(".tab")[1].dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }))');
  ok(await until(async () => { const x = await state(); return x.tabs.length === 4 && !x.tabs.includes('Page D'); }), 'middle-click closes a tab');
  await key('tab', '1', [CTRL]);
  await until(async () => (await state()).sel === 0);

  // Reload, find, bookmarks, history, downloads, zoom, back.
  await js('tab', 'window.__mark = 1');
  await key('tab', 'R', [CTRL]);
  ok(await until(async () => (await js('tab', 'window.__mark')) === undefined), 'Ctrl+R reloads');
  await key('tab', 'F', [CTRL]);
  ok(await until(async () => (await state()).find), 'Ctrl+F shows the find bar');
  await sleep(200);
  await type('find', 'blank');
  ok(await until(async () => (await js('find', 'status.textContent')) === '1 of 1'), 'it finds text on the page: ' + await js('find', 'status.textContent'));
  await key('find', 'Escape');
  ok(await until(async () => !(await state()).find), 'Esc closes it');
  // Bookmarks: the star's panel (Ctrl+D), the bar and its toggle, drag and drop on the bar, the manager.
  const links = () => { const out = []; const walk = n => n.children.forEach(c => c.children ? walk(c) : out.push(c)); walk(readJSON('bookmarks.json')); return out; };
  const barItems = () => js('bar', '[...document.querySelectorAll("#bmRow .bmi")].map(b => b.textContent)');
  ok(await js('bar', '!star.hidden && !document.querySelector("#star .solid")'), 'the address field has an empty star');
  await key('tab', 'D', [CTRL]);
  ok(await until(() => js('bar', '!starPanel.hidden && starPanel.classList.contains("anim") && document.activeElement === bmName && bmName.value === "Links"')),
    'Ctrl+D opens the star panel, growing out of the star, with the name ready to edit');
  ok(await until(() => js('bar', 'document.querySelector("#star .solid") !== null')), 'the star fills: the page is bookmarked at once');
  ok(await until(() => links().some(b => b.url === U('/links.html'))), 'and saved');
  await js('bar', 'bmFolder.value = "new"; bmFolder.onchange({ target: bmFolder }); bmNewFolder.value = "E2E"; bmName.value = "My links"; bmDone.click()');
  let tree;
  await until(() => (tree = readJSON('bookmarks.json'))?.children.some(c => c.title === 'E2E'));
  const e2eFolder = tree.children.find(c => c.title === 'E2E');
  ok(e2eFolder?.children?.[0]?.title === 'My links' && !tree.children.some(c => c.url), 'Done renames it and moves it into a new folder on the bar');
  ok(await until(() => js('bar', 'starPanel.hidden')), 'and closes the panel');
  await js('bar', `Promise.all([sfwb.invoke('bmAdd', 'bar', undefined, { title: 'Page B', url: ${JSON.stringify(U('/b.html'))} }),
    sfwb.invoke('bmAdd', 'bar', undefined, { title: 'Page C', url: ${JSON.stringify(U('/c.html'))} })])`);
  ok(await until(async () => (await barItems()).join() === 'E2E,Page B,Page C'), 'the bar shows its folder and links in order');
  // Drag and drop, through the page's own drag events: E2E to the end, then Page B into E2E.
  const dragTo = (from, to, where) => js('bar', `(() => {
    const items = [...document.querySelectorAll('#bmRow .bmi')], src = items.find(b => b.textContent === ${JSON.stringify(from)}), dst = items.find(b => b.textContent === ${JSON.stringify(to)});
    const r = dst.getBoundingClientRect(), x = r.left + r.width * ${where}, y = r.top + r.height / 2, dt = new DataTransfer();
    const ev = (t, el) => el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    ev('dragstart', src); ev('dragover', dst);
    const shown = !dropLine.hidden || dst.classList.contains('drop');
    ev('drop', dst); ev('dragend', src);
    return shown;
  })()`);
  ok(await dragTo('E2E', 'Page C', 0.95), 'dragging along the bar shows where it goes');
  ok(await until(async () => (await barItems()).join() === 'Page B,Page C,E2E'), 'and a drop reorders the bar');
  await dragTo('Page B', 'E2E', 0.5);
  ok(await until(async () => (await barItems()).join() === 'Page C,E2E'), 'dropping on a folder moves the link into it');
  ok(await until(() => { tree = readJSON('bookmarks.json'); return tree?.children.find(c => c.title === 'E2E')?.children.map(c => c.title).join() === 'My links,Page B'; }), 'the order is saved');
  await js('bar', '[...document.querySelectorAll("#bmRow .bmi")].find(b => b.textContent === "E2E").click()');
  ok(await until(() => js('bar', 'menus.length === 1 && [...menus[0].el.querySelectorAll(".bmi")].map(b => b.textContent).join() === "My links,Page B"')), 'a folder opens a menu of its contents');
  ok(await js('bar', '!!menus[0].el.querySelector(".all")') && await inMain('return view("bar").getBounds().height > 89;'), 'with Open All in Tabs, and the toolbar grows to show it');
  await js('bar', 'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  ok(await until(() => inMain('return view("bar").getBounds().height === 89;')), 'Escape closes it');
  await js('bar', `(() => {
    [...document.querySelectorAll('#bmRow .bmi')].find(b => b.textContent === 'E2E').click();
    const src = [...menus[0].el.querySelectorAll('.bmi')].find(b => b.textContent === 'Page B'), dst = document.querySelector('#bmRow .bmi'), r = dst.getBoundingClientRect(), dt = new DataTransfer();
    const ev = (t, el) => el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 2, clientY: r.top + 5 }));
    ev('dragstart', src); ev('dragover', dst); ev('drop', dst); ev('dragend', src);
  })()`);
  ok(await until(async () => (await barItems()).join() === 'Page B,Page C,E2E'), 'a link dragged out of a folder menu lands on the bar');
  await js('bar', `(() => {
    const dt = new DataTransfer(), row = document.getElementById('bmRow'), r = row.getBoundingClientRect();
    dt.setData('text/uri-list', ${JSON.stringify(U('/d.html'))});
    dt.setData('text/html', '<a href="${U('/d.html')}">Dropped link</a>');
    for (const t of ['dragover', 'drop']) row.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.right - 40, clientY: r.top + 5 }));
  })()`);
  ok(await until(async () => (await barItems()).join() === 'Page B,Page C,E2E,Dropped link'), 'a link dragged from a page onto the bar is bookmarked, named by its text');
  await js('bar', `Promise.all(${JSON.stringify(['Page B', 'Dropped link'])}.map(t => sfwb.invoke('bmRemove', info.get([...info.values()].find(x => x.node.title === t).node.id).node.id)))`);
  await until(async () => (await barItems()).join() === 'Page C,E2E');
  await key('tab', 'B', [CTRL, 'shift']);
  ok(await until(async () => await js('bar', 'document.getElementById("bmRow").hidden') && await inMain('return view("bar").getBounds().height === 62;')), 'Ctrl+Shift+B hides the bookmarks bar and the toolbar shrinks');
  ok(await until(() => readJSON('settings.json')?.bookmarksBar === false), 'which is remembered');
  await key('tab', 'B', [CTRL, 'shift']);
  ok(await until(async () => !await js('bar', 'document.getElementById("bmRow").hidden') && await inMain('return view("bar").getBounds().height === 89;')), 'and again shows it');
  // Double click on the empty tab bar: maximize, and back.
  const before0 = await inMain('return win.getBounds();');
  await js('bar', 'document.getElementById("tabs").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))');
  if (process.env.SFWB_SHOW) ok(await until(() => inMain('return win.isMaximized();')), 'a double click on the empty tab bar maximizes the window');
  await js('bar', 'document.getElementById("tabs").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))');
  ok(await until(() => inMain('return !win.isMaximized();')) && await until(async () => JSON.stringify(await inMain('return win.getBounds();')) === JSON.stringify(before0)), 'and again restores its size and place');
  await js('bar', 'document.querySelector(".tab").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))');
  await sleep(400);
  ok(!(await inMain('return win.isMaximized();')), 'but not on a tab');
  await key('tab', 'O', [CTRL, 'shift']);
  ok(await until(async () => (await state()).tabURL === 'sfwb://bookmarks/'), 'Ctrl+Shift+O opens the bookmark manager');
  ok(await until(async () => (await js('tab', '[...document.querySelectorAll("#list .item .n")].map(n => n.textContent).join()')) === 'Page C,E2E'), 'it lists the bar');
  await js('tab', 'q.value = "my links"; q.oninput()');
  ok(await until(async () => (await js('tab', 'document.querySelector("#list .item a.n")?.href')) === U('/links.html')), 'search finds the bookmark in its folder');
  const listed = () => js('tab', '[...document.querySelectorAll("#list .item .n")].map(n => n.textContent).join()');
  await js('tab', 'q.value = ""; openFolder("bar")');
  await js('tab', `(() => {
    const src = [...document.querySelectorAll('#list .item')].find(r => r.textContent.startsWith('Page C')), dst = [...document.querySelectorAll('#tree .tn')].find(t => t.textContent === 'E2E');
    const r = dst.getBoundingClientRect(), dt = new DataTransfer();
    const ev = (t, el) => el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 10, clientY: r.top + 5 }));
    ev('dragstart', src); ev('dragover', dst); ev('drop', dst); ev('dragend', src);
  })()`);
  ok(await until(async () => (await listed()) === 'E2E'), 'in the manager, a row dragged onto a folder in the tree moves into it');
  await js('tab', '[...document.querySelectorAll("#list .item")][0].querySelector(".del").click()');
  ok(await until(async () => (await listed()) === '' && await js('tab', '!toast.hidden && toastText.textContent.includes("E2E")')), 'Delete removes a folder and offers Undo');
  await js('tab', 'document.getElementById("undo").click()');
  ok(await until(async () => (await listed()) === 'E2E'), 'Undo puts it back');
  ok(await until(() => readJSON('bookmarks.json')?.children[0]?.children?.map(c => c.title).join() === 'My links,Page C'), 'with its contents, saved');
  await key('tab', 'H', [CTRL]);
  ok(await until(async () => (await state()).tabURL === 'sfwb://history/'), 'Ctrl+H opens history');
  const hist = await until(async () => { const h = await js('tab', '({ days: document.querySelectorAll("h2").length, rows: [...document.querySelectorAll("a.row")].map(a => a.href) })'); return h.rows.length >= 3 && h; });
  ok(hist && hist.days === 1 && hist.rows.includes(U('/b.html')), 'history is listed, grouped by day');
  await js('tab', 'q.value = "page c"; q.oninput()');
  const shown = await js('tab', '[...document.querySelectorAll("a.row")].filter(a => a.style.display !== "none").map(a => a.href)');
  ok(shown.length === 1 && shown[0] === U('/c.html'), 'history search filters the list');
  ok(await js('tab', 'typeof sfwb.invoke') === 'function', 'browser pages get the bridge to the main process');
  await key('tab', '1', [CTRL]);
  await until(async () => (await state()).sel === 0);
  await click('#dl');
  const file = path.join(downloadsDir, 'file.bin');
  ok(await until(() => fs.existsSync(file) && fs.statSync(file).size === 5000), 'a download is saved to the downloads folder');
  await key('tab', 'J', [CTRL]);
  ok(await until(async () => (await state()).tabURL === 'sfwb://downloads/'), 'Ctrl+J opens downloads');
  ok(await until(async () => (await js('tab', 'document.querySelector("a.row")?.textContent')) === 'file.binDone'), 'the download is listed as done');
  await key('tab', '1', [CTRL]);
  await until(async () => (await state()).sel === 0);
  await key('tab', '=', [CTRL]);
  ok(await until(async () => Math.abs((await state()).zoom - 1.1) < 0.01), 'Ctrl+= zooms in');
  await key('tab', '-', [CTRL]);
  await key('tab', '-', [CTRL]);
  ok(await until(async () => Math.abs((await state()).zoom - 0.9) < 0.01), 'Ctrl+- zooms out');
  await key('tab', '0', [CTRL]);
  ok(await until(async () => (await state()).zoom === 1), 'Ctrl+0 resets the zoom');
  await js('tab', `location.href = ${JSON.stringify(U('/c.html'))}`);
  await loaded(U('/c.html'));
  await key('tab', 'Left', ['alt']);
  ok(await until(async () => (await state()).tabURL === U('/links.html')), 'Alt+Left goes back');
  await key('tab', 'Right', ['alt']);
  ok(await until(async () => (await state()).tabURL === U('/c.html')), 'Alt+Right goes forward');
  await key('tab', 'L', [CTRL]);
  ok(await until(async () => { const x = await state(); return x.bar && x.focus === 'url'; }), 'Ctrl+L focuses the address field');
  await key('bar', 'Escape');
  await key('tab', 'F6');
  ok(await until(async () => (await state()).focus === 'url'), 'F6 focuses the address field');
  await key('bar', 'Escape');
  await js('tab', 'window.__mark = 1');
  await key('tab', 'F5');
  ok(await until(async () => (await js('tab', 'window.__mark')) === undefined), 'F5 reloads');
  await key('tab', 'F3');
  ok(await until(async () => (await state()).find), 'F3 opens the find bar');
  await key('find', 'Escape');
  await until(async () => !(await state()).find);

  // Fill window with video: the page's own fullscreen button fills the window, not the screen.
  await js('tab', `location.href = ${JSON.stringify(U('/player.html'))}`);
  await loaded(U('/player.html'));
  const size = await js('tab', '[innerWidth, innerHeight]');
  await js('tab', 'document.getElementById("fs").click()');
  let r = await until(async () => { const v = await js('tab', '(() => { const r = document.getElementById("player").getBoundingClientRect(); return [r.width, r.height, document.fullscreenElement?.id]; })()'); return v[0] === size[0] && v; });
  ok(r && r[1] === size[1] && r[2] === 'player', "a site's fullscreen button fills the window");
  ok(!(await state()).full, 'and the window does not go full screen');
  await key('tab', 'Escape');
  ok(await until(async () => (await js('tab', 'document.getElementById("player").getBoundingClientRect().width')) === 320), 'Esc leaves');
  await key('tab', 'F', [CTRL, 'shift']);
  ok(await until(async () => (await js('tab', 'document.getElementById("player").getBoundingClientRect().width')) === size[0]), 'Ctrl+Shift+F fills the window with the biggest video');
  await key('tab', 'F', [CTRL, 'shift']);
  ok(await until(async () => (await js('tab', 'document.getElementById("player").getBoundingClientRect().width')) === 320), 'and again leaves');
  ok(await js('tab', 'typeof window.sfwb') === 'undefined', 'websites get no bridge to the main process');
  const ua = await js('tab', 'navigator.userAgent');
  ok(/Chrome\//.test(ua) && !/Electron|SFW/i.test(ua), 'the user agent is plain Chrome: ' + ua);

  // Opacity, keep on top, lowest opacity from Settings.
  await js('bar', 'sfwb.invoke("setOpacity", 0.2)');
  ok(Math.abs((await state()).opacity - 0.5) < 0.01 || !isMac && process.platform === 'linux', 'opacity never goes below the lowest opacity (50%)');
  await key('tab', ',', [CTRL]);
  ok(await until(async () => (await state()).pages.some(u => u.startsWith('sfwb://settings'))), 'Ctrl+, opens Settings');
  await sleep(500);
  await inMain(`const w = BrowserWindow.getAllWindows()[0]; return w.webContents.executeJavaScript('(() => { const m = document.getElementById("minOpacity"); m.value = "0.3"; m.onchange({ target: m }); })()');`);
  await sleep(200);
  await js('bar', 'sfwb.invoke("setOpacity", 0.2)');
  ok(Math.abs((await state()).opacity - 0.3) < 0.01, 'a lower floor from Settings lets it go to 30%');
  ok(readJSON('settings.json')?.minOpacity === 0.3 || await sleep(600) || readJSON('settings.json')?.minOpacity === 0.3, 'the floor is saved');
  await js('bar', 'document.getElementById("pin").click()');
  s = await until(async () => { const x = await state(); return x.onTop && x; });
  ok(s && s.onTop, 'the pin keeps the window on top');
  ok(await js('bar', 'document.querySelector("#pin .solid") !== null'), 'and its icon is filled');

  // Ad blocker: the list blocks localhost and hides .ad-banner; the shield allows ads on one site.
  ok(await until(() => fs.existsSync(path.join(userData, 'adblock-engine.bin')), 20000), 'the ad blocker builds its engine and caches it on disk');
  await js('tab', `location.href = ${JSON.stringify(U('/ads.html'))}`);
  await loaded(U('/ads.html'));
  ok(await until(async () => (await js('tab', 'window.failed')) === 1), 'ad requests are blocked');
  ok(await until(async () => (await js('tab', 'getComputedStyle(document.querySelector(".ad-banner")).display')) === 'none'), 'ad elements are hidden');
  ok(await js('bar', 'document.querySelector("#shield .solid") !== null'), 'the shield shows blocking is on');
  await js('bar', 'document.getElementById("shield").click()');
  ok(await until(() => js('bar', '!$("shieldPanel").hidden && $("siteName").textContent === "On 127.0.0.1" && $("siteOn").checked')),
    'the shield opens its panel, with "On 127.0.0.1" switched on');
  await js('bar', '$("siteOn").click()');
  ok(await until(async () => (await js('tab', 'window.loaded')) === 1), 'its site switch allows ads on this site (and reloads)');
  ok(await until(() => js('bar', '!$("siteOn").checked')), 'and the switch follows');
  await sleep(500);
  ok(readJSON('settings.json')?.adblockAllow?.includes('127.0.0.1'), 'the allowed site is saved');
  await js('bar', '$("siteOn").click()');
  ok(await until(async () => (await js('tab', 'window.failed')) === 1), 'switching it on again blocks them again');
  await js('bar', 'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  ok(await js('bar', '$("shieldPanel").hidden'), 'Escape closes the panel');
  const before = (await state()).tabs.length;
  await js('tab', `location.href = ${JSON.stringify(U('/links.html'))}`);
  await loaded(U('/links.html'));
  await click('#adpop');
  await sleep(800);
  ok((await state()).tabs.length === before, 'ad pop-ups are blocked');

  // Login autofill, with a saved password for 127.0.0.1.
  await inMain(`const { safeStorage, app } = electron;
    const fs = process.mainModule.require('node:fs'), path = process.mainModule.require('node:path');
    fs.writeFileSync(path.join(app.getPath('userData'), 'passwords.bin'), safeStorage.encryptString(JSON.stringify([
      { host: '127.0.0.1', scheme: 'http', username: 'alice@example.com', password: 'a' }, { host: '127.0.0.1', scheme: 'http', username: 'bob', password: 's3cret' },
      { host: 'other.com', username: 'eve', password: 'x' }])));`);
  await js('tab', `location.href = ${JSON.stringify(U('/login.html'))}`);
  await loaded(U('/login.html'));
  await click('#search');
  await sleep(300);
  ok(await js('tab', 'document.documentElement.lastElementChild.tagName') === 'BODY', 'no list of logins on a search box');
  await click('#email');
  const box = await until(() => js('tab', '(() => { const h = document.documentElement.lastElementChild; const r = h.getBoundingClientRect(); return h.tagName === "DIV" && r.height > 40 && [r.x, r.y, r.height]; })()'));
  ok(box, 'a list of saved logins appears under the email field');
  ok(await js('tab', 'typeof window.webkit') === 'undefined', "the page can't see the autofill's message handler");
  await js('tab', 'document.documentElement.lastElementChild.click()');
  ok(await js('tab', 'document.getElementById("pw").value') === '', 'a scripted click fills nothing');
  await inMain(`for (const type of ['mouseDown', 'mouseUp']) tab.sendInputEvent({ type, x: ${Math.round(box[0] + 30)}, y: ${Math.round(box[1] + 22 + 28 + 14)}, button: 'left', clickCount: 1 });`);
  ok(await until(async () => (await js('tab', '[email.value, pw.value].join(" ")')) === 'bob s3cret'), 'a real click fills the username and password');

  // The toolbar appears when the pointer is at the top edge, and hides 0.6s after it leaves. The pointer is made up:
  // the real one is someone's.
  await key('tab', 'Escape');
  const placeTop = y => inMain(`electron.screen.getCursorScreenPoint = () => { const b = win.getContentBounds(); return { x: b.x + 100, y: b.y + ${y} }; };`);
  await js('bar', 'document.activeElement?.blur(); report()');   // Escape left the keyboard on the shield, which keeps the toolbar
  await placeTop(400);
  await until(async () => !(await state()).bar, 2000);
  ok(!(await state()).bar, 'toolbar hidden while the pointer is away');
  await placeTop(3);
  ok(await until(async () => (await state()).bar, 1000), 'pointer at the top edge shows it');
  await placeTop(40);
  await sleep(900);
  ok((await state()).bar, 'it stays while the pointer is over it');
  await placeTop(300);
  await sleep(300);
  ok((await state()).bar, 'it does not hide at once');
  ok(await until(async () => !(await state()).bar, 1500), 'it hides after the pointer leaves: ' + JSON.stringify([await inMain(`const w = process.mainModule.require(${JSON.stringify(path.join(DIR, 'main.js'))}).wins()[0]; return { busy: w.barBusy, menu: !!w.menuOpen };`), await js('bar', '({ focus: document.hasFocus(), active: document.activeElement?.id || document.activeElement?.tagName, open: [pop, panel, starPanel, plugPanel, ...menus.map(m => m.el)].filter(p => !p.hidden).map(p => p.id || p.className), dragId })')]));

  // Panic: pause, mute and minimize; again to undo. Then the cover page.
  await js('tab', `location.href = ${JSON.stringify(U('/player.html'))}`);
  await loaded(U('/player.html'));
  await panic();
  r = await until(() => inMain('return win.isMinimized() && tab.isAudioMuted() && [win.isMinimized(), tab.isAudioMuted()];'));
  ok(r, 'panic mutes and minimizes');
  await panic();
  r = await until(() => inMain('return !win.isMinimized() && !tab.isAudioMuted();'));
  ok(r, 'pressing it again brings everything back');
  await settingsJS(`(async () => { await sfwb.invoke('set', 'panicAction', 'cover'); await sfwb.invoke('set', 'coverSite', '${U('/d.html')}');
    await sfwb.invoke('set', 'coverKind', 'site'); })()`);
  ok(await until(() => inMain(`return kids.some(v => v.webContents.getURL() === ${JSON.stringify(U('/d.html'))} && !v.getVisible());`)), 'keep ready loads the cover page hidden in the background');
  await panic();
  r = await until(() => inMain(`const top = kids[kids.length - 1]; return top.webContents.getURL() === ${JSON.stringify(U('/d.html'))} && top.getVisible() && tab.isAudioMuted();`));
  ok(r, 'panic covers the window with the chosen site and mutes');
  ok((await state()).opacity === 1, 'the cover is fully opaque');
  await panic();
  r = await until(() => inMain(`return !kids.some(v => v.webContents.getURL() === ${JSON.stringify(U('/d.html'))} && v.getVisible()) && !tab.isAudioMuted();`));
  ok(r && Math.abs((await state()).opacity - 0.3) < 0.01, 'pressing it again uncovers and restores the opacity');

  // Ctrl+N, then quit and start again: tabs, on-top, opacity and window bounds come back.
  await key('tab', 'N', [CTRL]);
  ok(await until(async () => (await state()).wins === 2), 'Ctrl+N opens a new window');
  await inMain(`BaseWindow.getAllWindows().find(w => !(w instanceof BrowserWindow) && ['', 'about:blank'].includes(w.contentView.children[0].webContents.getURL())).close();`);
  await until(async () => (await state()).wins === 1);
  await key('tab', '1', [CTRL]);
  await sleep(300);
  const bounds = await inMain('return win.getBounds();');
  await app.close();
  const saved = readJSON('settings.json');
  ok(saved.lastTabs.length > 0 && saved.lastTabs.every(u => u.startsWith('http')), 'the session is saved, web pages only: ' + saved.lastTabs.length);
  await launch([]);
  s = await until(async () => { const x = await state(); return x.tabs.length === saved.lastTabs.length && x; });
  ok(s && s.tabURL === saved.lastTabs[saved.lastSelected], 'open tabs are restored, with the same one selected: ' + s?.tabs?.join(' | '));
  ok(s && s.onTop, 'keep on top is restored');
  if (process.env.SFWB_SHOW) ok(s && Math.abs(s.opacity - 0.3) < 0.01, 'opacity is restored');
  const b2 = await inMain('return win.getBounds();');
  ok(JSON.stringify(b2) === JSON.stringify(bounds), 'window position and size are restored');
  ok((await state()).pages.length === 0, 'no first-launch windows the second time');
  await app.close();

  server.close();
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(downloadsDir, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})().catch(async e => { console.error(e); await app?.close().catch(() => {}); process.exit(1); });
