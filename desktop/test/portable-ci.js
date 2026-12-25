// The portable zip on a throwaway Windows computer: unpacked and opened as a person would, moved to another folder, and
// taken to "another computer" and back. Usage: node test/portable-ci.js <portable zip> <a newer version>
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const [zip, newer] = process.argv.slice(2);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-portable-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const ok = (c, what) => { console.log(c ? 'ok  ' : 'FAIL', what); if (!c) failures++; };
const until = async (f, s = 60) => { const end = Date.now() + s * 1000; while (Date.now() < end) { if (f()) return true; await sleep(300); } return false; };
const ps = code => execFileSync('powershell', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim();
const running = () => ps("@(Get-Process 'SFW Browser' -ErrorAction SilentlyContinue).Count") !== '0';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const signed = JSON.stringify({ version: newer, files: { win: { name: `SFW-Browser-Setup-${newer}.exe`, size: 5, sha256: 'a'.repeat(64) } } });
const requests = [], cookies = [];
const server = http.createServer((q, r) => {
  requests.push(q.url);
  if (q.url === '/latest/download/update.json') return r.end(JSON.stringify({ signed, signature: crypto.sign(null, Buffer.from(signed), privateKey).toString('base64') }));
  if (q.url === '/page') cookies.push(q.headers.cookie || 'none');
  r.writeHead(200, { 'content-type': 'text/html', ...(q.url === '/page' && !q.headers.cookie && { 'set-cookie': `who=${cookies.length}; Path=/; Max-Age=99999` }) });
  r.end('<!doctype html><title>Page</title>');
});
/** What the app would have left in the person's profile, had it not been portable. */
const traces = () => [process.env.APPDATA, process.env.LOCALAPPDATA, path.join(process.env.LOCALAPPDATA, 'Programs')].flatMap(d => fs.existsSync(d) ? fs.readdirSync(d).filter(n => /sfw/i.test(n)).map(n => path.join(d, n)) : []);

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let home = path.join(T, 'USB belleği');
  const app = () => path.join(home, 'SFW Browser'), data = () => path.join(app(), 'data'), computers = () => path.join(data(), 'computers');
  fs.mkdirSync(home);
  // "Extract All" in Explorer; if it can't here, .NET, so the rest is still tried.
  const count = d => fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).length : 0;
  let files = -1;
  try { execFileSync('powershell', ['-NoProfile', '-Command', `$s = New-Object -ComObject Shell.Application; $s.NameSpace('${home}').CopyHere($s.NameSpace('${path.resolve(zip)}').Items(), 0x14)`], { timeout: 180e3, stdio: 'inherit' }); } catch (e) { console.log(e.message.slice(0, 300)); }
  for (let i = 0; i < 30 && files !== count(home); i++) { files = count(home); await sleep(2000); }
  const good = fs.existsSync(path.join(app(), 'SFW Browser.exe')) && fs.existsSync(path.join(data(), 'README.txt'));
  const inside = execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-tf', path.resolve(zip)], { encoding: 'utf8' }).trim().split('\n').length;
  ok(good && files === inside, `Explorer unpacks it: ${files} of ${inside} files and folders`);
  if (!good) { fs.rmSync(home, { recursive: true, force: true }); ps(`Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('${path.resolve(zip)}', '${home}')`); }
  ok(fs.readdirSync(data()).join() === 'README.txt', 'with an empty data folder');
  const was = traces();
  ok(!was.length, `a clean profile to start with ${was}`);
  fs.writeFileSync(path.join(data(), 'settings.json'), JSON.stringify({ vpn: 'off', dns: 'system', adblock: false, importOffered: true, panicSetUp: true, lastTabs: [`${base}/page`] }));
  /** Opens it, waits for its page, closes the window as a person would; what the page was sent. */
  const visit = async () => {
    const n = cookies.length;
    spawn(path.join(app(), 'SFW Browser.exe'), [], { detached: true, stdio: 'ignore', env: { ...process.env, SFWB_UPDATE_BASE: base,
      SFWB_UPDATE_KEY: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') } }).unref();
    if (!await until(() => cookies.length > n)) return 'never opened';
    await sleep(6000);   // the update check, and the session's file
    ps("Get-Process 'SFW Browser' | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }");
    if (!await until(() => !running(), 30)) { ok(false, 'it closes'); execFileSync('taskkill', ['/F', '/T', '/IM', 'SFW Browser.exe'], { stdio: 'ignore' }); await until(() => !running(), 20); }
    return cookies[n];
  };
  ok(await visit() === 'none', 'it opens');
  const [here, ...more] = fs.readdirSync(computers());
  ok(/^[0-9a-f]{12}$/.test(here) && !more.length && fs.existsSync(path.join(computers(), here, 'Local State')), `this computer's folder, with the key of its cookies: ${here}`);
  ok(JSON.parse(fs.readFileSync(path.join(data(), 'settings.json'), 'utf8')).lastTabs?.[0]?.endsWith('/page'), 'its tabs are kept in the data folder');
  ok(requests.includes('/latest/download/update.json'), 'it asks for a new version');
  ok(!requests.some(u => u.startsWith('/download/')) && !fs.existsSync(path.join(data(), 'update')), "but doesn't put it in");
  ok(!traces().length, `nothing in the person's profile ${traces()}`);

  // As when a USB stick is taken out: nothing may hold on to the folder for long once the window is closed.
  const t = Date.now();
  let free = false;
  for (let i = 0; i < 60 && !free; i++) {
    try { fs.renameSync(home, path.join(T, 'E')); free = true; } catch (e) {
      if (i % 10 === 0) console.log(`${((Date.now() - t) / 1000).toFixed(1)} s: ${e.code}; still running from it: ${ps("Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*sfwb-portable-*' -or $_.CommandLine -like '*sfwb-portable-*' } | ForEach-Object { $_.Name + ' ' + $_.ProcessId }").replace(/\s+/g, ' ') || 'nothing'}`);
      await sleep(500);
    }
  }
  ok(free, `closed: its folder is free after ${((Date.now() - t) / 1000).toFixed(1)} s`);
  if (free) home = path.join(T, 'E');
  ok(await visit() === 'who=1', 'moved to another folder: the tab and the sign-in come along');
  fs.renameSync(path.join(computers(), here), path.join(computers(), 'elsewhere'));
  ok(await visit() === 'none', 'on another computer: the same tab, signed out');
  fs.rmSync(path.join(computers(), here), { recursive: true, force: true });
  fs.renameSync(path.join(computers(), 'elsewhere'), path.join(computers(), here));
  ok(await visit() === 'who=1', 'back on the first one: signed in as before');
  ok(!traces().length, `still nothing in the person's profile ${traces()}`);
  server.close();
  console.log(failures ? `${failures} failed\nrequests: ${requests.join(' ')}\ncookies: ${cookies.join(' ')}\ndata: ${fs.readdirSync(data()).join(' ')}` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
