// The portable version, end to end: everything in its own folder, a computer's cookies and passwords in a folder of their
// own that another computer leaves alone, and a new version announced but not put in. SFWB_PORTABLE stands for the zip's
// "data" folder; the real zip runs on Windows in .github/workflows/update-test.yml (portable-ci.js).
// Run: npm run test:portable. Network: only 127.0.0.1.
const crypto = require('node:crypto');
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
async function until(f, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { const v = await f(); if (v) return v; } catch {} }
  try { return await f(); } catch { return undefined; }
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const signed = JSON.stringify({ version: '99.0.0', files: { win: { name: 'SFW-Browser-Setup-99.0.0.exe', size: 5, sha256: 'a'.repeat(64) } } });
const asked = [], cookies = [];
const server = http.createServer((q, r) => {
  asked.push(q.url);
  if (q.url === '/latest/download/update.json') return r.end(JSON.stringify({ signed, signature: crypto.sign(null, Buffer.from(signed), privateKey).toString('base64') }));
  if (q.url === '/page') cookies.push(q.headers.cookie || 'none');
  r.writeHead(200, { 'content-type': 'text/html', ...(q.url === '/set' && { 'set-cookie': 'who=me; Path=/; Max-Age=99999' }) });
  r.end('<!doctype html><title>Page</title>');
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, T = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-portable-'));
  const data = path.join(T, 'data'), usual = path.join(T, 'usual'), none = path.join(T, 'none'), computers = path.join(data, 'computers');
  for (const d of [data, usual, none]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, vpn: 'off', dns: 'system', adblock: false }));
  const open = async (...urls) => {
    const app = await _electron.launch({ executablePath: require(path.join(DIR, 'node_modules', 'electron')), args: [DIR, ...urls], env: localEnv(usual, {
      SFWB_PORTABLE: data, SFWB_HELPERS: none, SFWB_UPDATE_BASE: base, SFWB_UPDATE_KEY: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') }) });
    app.M = (body, arg) => app.evaluate(new Function('electron', 'arg', `const main = process.mainModule.require(${JSON.stringify(path.join(DIR, 'main.js'))}); const w = main.wins()[0]; return (async () => { ${body} })();`), arg);
    app.go = u => app.M('await w.wc.loadURL(arg).catch(() => {});', base + u);
    app.saved = () => app.evaluate(({ app, safeStorage }) => { const m = process.mainModule.require, f = m('node:path').join(app.getPath('sessionData'), 'passwords.bin'); try { return safeStorage.decryptString(m('node:fs').readFileSync(f)); } catch (e) { return e.code; } });
    await until(() => app.M('return !!w;'), 15000);
    return app;
  };
  const close = async app => { await app.M('for (const x of main.wins()) x.saveSession?.(true); await electron.session.defaultSession.cookies.flushStore();').catch(e => console.log(e.message)); await app.close(); };
  let app;
  try {
    app = await open(base + '/set');
    const note = () => app.M(`return w.note ? await w.note.webContents.executeJavaScript('document.getElementById("text").textContent') : '';`);
    ok(await until(async () => await note() === '99.0.0 is out: see Settings'), 'a new version: a note says so');
    await app.go('/page');
    ok(cookies.at(-1) === 'who=me', 'a site signs in');
    await app.evaluate(({ app, safeStorage }) => process.mainModule.require('node:fs').writeFileSync(process.mainModule.require('node:path').join(app.getPath('sessionData'), 'passwords.bin'), safeStorage.encryptString('secret of this computer')));
    ok(!asked.some(u => u.startsWith('/download/')) && !fs.existsSync(path.join(data, 'update')), "but it isn't downloaded");
    await app.M(`await w.note.webContents.executeJavaScript('document.getElementById("later").click()');`);
    ok(await until(() => app.M('return !w.note;')), 'Not now sends the note away');
    await close(app);
    const [here, ...more] = fs.readdirSync(computers);
    ok(/^[0-9a-f]{12}$/.test(here) && !more.length, `this computer has a folder of its own: ${here}`);
    const mine = fs.readdirSync(path.join(computers, here)), shared = fs.readdirSync(data);
    ok(mine.includes('passwords.bin') && mine.includes('Local State') && !shared.includes('Local State') && !shared.includes('Cookies'), 'with the passwords, the cookies and their key');
    ok(shared.includes('settings.json') && shared.includes('history.json') && !mine.includes('settings.json'), 'settings and history are for every computer');
    ok(!fs.readdirSync(usual).length, `nothing in the usual folder: ${fs.readdirSync(usual).join(' ') || 'empty'}`);

    app = await open();
    ok(await until(() => app.M('return w.wc.getURL().endsWith("/page");')) && await until(() => cookies.length > 1 && cookies.at(-1) === 'who=me'), 'opened again: its tab and the sign-in are there');
    ok(await app.saved() === 'secret of this computer', 'and the passwords');
    await close(app);

    fs.renameSync(path.join(computers, here), path.join(computers, 'elsewhere'));
    const before = fs.readFileSync(path.join(computers, 'elsewhere', 'Local State'), 'utf8'), n = cookies.length;
    app = await open();
    ok(await until(() => cookies.length > n) && cookies.at(-1) === 'none' && await app.saved() === 'ENOENT', 'on another computer: the same tab, signed out, no passwords');
    await close(app);
    ok(fs.readFileSync(path.join(computers, 'elsewhere', 'Local State'), 'utf8') === before && fs.existsSync(path.join(computers, 'elsewhere', 'passwords.bin')), "the first computer's are left alone");
    fs.rmSync(path.join(computers, here), { recursive: true, force: true });
    fs.renameSync(path.join(computers, 'elsewhere'), path.join(computers, here));
    const m = cookies.length;
    app = await open();
    ok(await until(() => cookies.length > m) && cookies.at(-1) === 'who=me' && await app.saved() === 'secret of this computer', 'and work when it comes back');
    await close(app);
  } catch (e) { ok(false, e.stack); await app?.close().catch(() => {}); }
  server.close();
  fs.rmSync(T, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
