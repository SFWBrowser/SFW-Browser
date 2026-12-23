// The whole update, on a throwaway Windows or Linux computer (it installs the app): an older build finds a newer one on a
// local server, installs it and opens again. Usage: node test/update-ci.js <old installer or AppImage> <new one> <new version>
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const [oldFile, newFile, version] = process.argv.slice(2);
const WIN = process.platform === 'win32';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-update-'));
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const ok = (c, what) => { console.log(c ? 'ok  ' : 'FAIL', what); if (!c) failures++; };
const until = async (f, s = 120) => { const end = Date.now() + s * 1000; while (Date.now() < end) { if (f()) return true; await sleep(500); } return false; };

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const name = path.basename(newFile);
const signed = JSON.stringify({ version, files: { [WIN ? 'win' : 'linux']: { name, size: fs.statSync(newFile).size, sha256: sha(newFile) } } });
const updateJSON = JSON.stringify({ signed, signature: crypto.sign(null, Buffer.from(signed), privateKey).toString('base64') });
const requests = [];
const server = http.createServer((q, r) => {
  requests.push(q.url);
  if (q.url === '/latest/download/update.json') r.end(updateJSON);
  else if (q.url === `/download/v${version}/${name}`) fs.createReadStream(newFile).pipe(r);
  else { r.statusCode = 404; r.end(); }
});

let installed = path.join(T, 'SFW Browser.AppImage');
/** Where the Windows installer put it. */
const findInstalled = () => {
  const programs = path.join(process.env.LOCALAPPDATA, 'Programs');
  const dir = fs.existsSync(programs) && fs.readdirSync(programs).find(d => fs.existsSync(path.join(programs, d, 'SFW Browser.exe')));
  if (!dir) throw new Error('not installed; in Programs: ' + (fs.existsSync(programs) ? fs.readdirSync(programs).join(', ') : 'no such folder'));
  installed = path.join(programs, dir, 'SFW Browser.exe');
  console.log('installed in', installed);
};
// The new version, opened by the installer, doesn't get this process's variables: on Windows both use the usual folder.
const data = WIN ? path.join(process.env.APPDATA, 'SFW Browser') : path.join(T, 'data');
const ps = code => execFileSync('powershell', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim();
const installedVersion = () => WIN ? ps(`(Get-Item '${installed}' -ErrorAction SilentlyContinue).VersionInfo.ProductVersion`).replace(/\.0$/, '') : sha(installed) === sha(newFile) ? version : 'old';
const pids = () => {
  try {
    if (WIN) return ps("(Get-Process 'SFW Browser' -ErrorAction SilentlyContinue).Id").split(/\s+/).filter(Boolean).map(Number);
    return execFileSync('pgrep', ['-x', 'sfw-browser'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number);
  } catch { return []; }
};
const stop = async () => { try { WIN ? execFileSync('taskkill', ['/F', '/T', '/IM', 'SFW Browser.exe'], { stdio: 'ignore' }) : execFileSync('pkill', ['-x', 'sfw-browser']); } catch {} await until(() => !pids().length, 20); };
const settings = s => { fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ vpn: 'off', dns: 'system', adblock: false, importOffered: true, panicSetUp: true, lastTabs: [`http://127.0.0.1:${server.address().port}/page`], ...s })); };
const reset = async () => {
  await stop();
  fs.rmSync(path.join(data, 'update'), { recursive: true, force: true });
  if (WIN) { execFileSync(path.resolve(oldFile), ['/S', '/currentuser'], { stdio: 'inherit' }); findInstalled(); } else { fs.rmSync(installed, { force: true }); fs.copyFileSync(oldFile, installed); fs.chmodSync(installed, 0o755); }
};
const open = () => spawn(installed, WIN ? [] : ['--no-sandbox'], { detached: true, stdio: 'ignore', env: { ...process.env, SFWB_UPDATE_BASE: `http://127.0.0.1:${server.address().port}`,
  SFWB_UPDATE_KEY: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64'), ...(WIN ? {} : { SFWB_USER_DATA: data }) } }).unref();

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await reset();
  ok(await until(() => installedVersion() !== '' && installedVersion() !== version, 30), `the old version is there (${installedVersion()})`);
  settings({});
  open();
  ok(await until(() => pids().length > 0, 60), 'it opens');
  const first = pids();
  ok(await until(() => installedVersion() === version), `found at launch: ${version} is installed (${installedVersion()})`);
  ok(await until(() => pids().length > 0 && !pids().some(p => first.includes(p)), 60), 'and opened again');
  await sleep(5000);
  ok(pids().length > 0, 'and stays open');
  ok(await until(() => !fs.existsSync(path.join(data, 'update')), 30), 'nothing left behind');
  ok(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')).lastTabs?.[0]?.endsWith('/page'), 'its tabs are kept');

  await reset();
  settings({ panicSetUp: false });   // the panic key is being chosen: no restart now
  open();
  ok(await until(() => fs.existsSync(path.join(data, 'update', 'ready.json'))), 'in use: the update waits');
  await sleep(3000);
  ok(installedVersion() !== version, 'the old version is still there');
  await stop();
  settings({});
  open();
  ok(await until(() => installedVersion() === version), 'and goes in at the next launch');
  ok(await until(() => pids().length > 0, 60), 'which opens the new version');
  await stop();
  server.close();
  console.log(failures ? `${failures} failed\nrequests: ${requests.join(' ')}` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
