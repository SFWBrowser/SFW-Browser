// Built-in VPN for the browser's traffic only: Cloudflare WARP (free, no account) through the bundled wireproxy
// (userspace WireGuard, ISC licence), or Tor through the bundled Tor. Both offer a local SOCKS5 proxy the browser uses,
// and a local HTTP proxy (CONNECT) for helpers that can't speak SOCKS, such as aria2 for Fast Downloads.
const { app } = require('electron');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const http = require('http');

const MODES = [
  { id: 'warp', name: 'Cloudflare WARP: free, unlimited, no account' },
  { id: 'tor', name: 'Tor: free, most private, slower' },
  { id: 'off', name: 'Off: no VPN' },
];

// Packaged: resources/helpers; from source: helpers/<win|mac|linux> (made by scripts/helpers.js). SFWB_HELPERS: another
// folder, for the tests.
const helper = name => {
  const file = name + (process.platform === 'win32' ? '.exe' : '');
  const p = process.env.SFWB_HELPERS ? path.join(process.env.SFWB_HELPERS, file) : app.isPackaged ? path.join(process.resourcesPath, 'helpers', file) : path.join(__dirname, 'helpers', { win32: 'win', darwin: 'mac' }[process.platform] || process.platform, file);
  return fs.existsSync(p) ? p : null;
};

// SFWB_LOCAL_ONLY, for the tests: nothing leaves this computer. WARP registers at and connects to 127.0.0.1 (where
// nothing answers), and Tor never goes online.
const LOCAL = !!process.env.SFWB_LOCAL_ONLY;

let child = null, port = 0, httpPort = 0, status = 'Off', down = false, stopping = false, onChange = () => {}, sessions = [], getMode = () => 'warp', getDNS = () => '1.1.1.1';
const dir = () => app.getPath('userData');
const pidFile = () => path.join(dir(), 'vpn-helper.pid');
const off = () => !MODES.some(m => m.id === getMode() && m.id !== 'off');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = url => new Promise(resolve => {
  http.get(url, { timeout: 1000 }, r => { r.resume(); resolve(r.statusCode); }).on('error', () => resolve(0)).on('timeout', function () { this.destroy(); });
});

// The device registered with WARP on first use, kept next to the settings.
async function warpAccount() {
  const file = path.join(dir(), 'warp.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const raw = (k, type) => k.export({ format: 'der', type }).subarray(-32).toString('base64');
  const r = await fetch(LOCAL ? 'http://127.0.0.1:9/v0a2158/reg' : 'https://api.cloudflareclient.com/v0a2158/reg', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', 'user-agent': 'okhttp/3.12.1', 'cf-client-version': 'a-6.30-3596' },
    body: JSON.stringify({ key: raw(publicKey, 'spki'), install_id: '', fcm_token: '', tos: new Date().toISOString(), model: 'PC', type: 'Android', locale: 'en_US' }),
  });
  if (!r.ok) throw new Error(`Cloudflare answered ${r.status}.`);
  const j = await r.json();
  const peer = j.config?.peers?.[0], a = j.config?.interface?.addresses;
  if (!peer?.public_key || !a?.v4 || !a?.v6) throw new Error('Cloudflare WARP refused the registration.');
  // The endpoint by address, so a network that blocks the name can't stop the tunnel.
  const host = (peer.endpoint?.v4 || '162.159.192.1:0').split(':')[0];
  const acct = { privateKey: raw(privateKey, 'pkcs8'), address4: a.v4, address6: a.v6, peerKey: peer.public_key, endpoint: host + ':2408' };
  fs.writeFileSync(file, JSON.stringify(acct), { mode: 0o600 });
  return acct;
}

/** The helper a browser that was killed or crashed left running, ended on the next start. Tor and aria2 are told the
 *  browser's process id and end with it; wireproxy can't be. */
function endStale() {
  let pid = 0;
  try { pid = Number(fs.readFileSync(pidFile(), 'utf8')); fs.rmSync(pidFile()); } catch {}
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    // Only if that process is still the helper: process ids are reused.
    const name = process.platform === 'win32'
      ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }).toString()
      : execFileSync('ps', ['-p', String(pid), '-o', 'comm=']).toString();
    if (/(^|[\\/"])(wireproxy|tor)(\.exe)?("|\s*$)/m.test(name)) process.kill(pid);
  } catch {}
}

let retryTimer = null, fails = 0;
function launch(bin, args, onOutput) {
  stopping = false;
  // Linux Tor needs its own libcrypto and libevent, which sit next to it.
  const env = process.platform === 'linux' ? { ...process.env, LD_LIBRARY_PATH: path.dirname(bin) } : process.env;
  const p = spawn(bin, args, { stdio: ['ignore', onOutput ? 'pipe' : 'ignore', 'ignore'], windowsHide: true, env });
  if (onOutput) p.stdout.on('data', onOutput);
  // Could not start it at all (blocked by an antivirus, say): no exit code, so mark it.
  p.failed = false;
  p.on('error', () => { p.failed = true; });
  const started = Date.now();
  try { if (p.pid) fs.writeFileSync(pidFile(), String(p.pid)); } catch {}
  p.on('exit', () => {
    try { if (fs.readFileSync(pidFile(), 'utf8') === String(p.pid)) fs.rmSync(pidFile()); } catch {}
    if (stopping || child !== p) return;
    // The tunnel died on its own: hold the pages and try again shortly, then less often while it keeps dying (3 s, 6 s,
    // 12 s … a minute). One that ran for a minute starts that over.
    child = null; port = httpPort = 0; down = true; status = 'Reconnecting… Pages wait until the VPN is back.'; apply(); onChange();
    if (Date.now() - started > 60000) fails = 0;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (!child && !off()) restart(); }, Math.min(60000, 3000 * 2 ** fails++));
  });
  child = p;
  return p;
}

// Where to reach WARP: the address it gave, then the other ports and addresses its apps fall back to (some networks
// block UDP 2408). The one that worked is remembered.
const WARP_PORTS = [2408, 500, 1701, 4500, 854];
const WARP_HOSTS = ['162.159.192.1', '162.159.193.1', '188.114.97.1'];

async function startWARP() {
  const bin = helper('wireproxy');
  if (!bin) throw new Error('the VPN component is missing.');
  const g = generation;   // a newer restart() makes this attempt stale: it must not launch anything
  const acct = await warpAccount();
  const host = acct.endpoint.split(':')[0];
  const tries = [...new Set([acct.endpoint, ...WARP_PORTS.map(n => `${host}:${n}`), ...WARP_HOSTS.map(h => `${h}:2408`)]
    .map(e => LOCAL ? '127.0.0.1:' + e.split(':').pop() : e))];
  for (const endpoint of tries) {
    const ports = await tryWARP(bin, acct, endpoint, g);
    if (ports) {
      if (endpoint !== acct.endpoint) { acct.endpoint = endpoint; fs.writeFileSync(path.join(dir(), 'warp.json'), JSON.stringify(acct), { mode: 0o600 }); }
      return ports;
    }
  }
  throw new Error("Cloudflare WARP didn't answer (this network may block it).");
}

/** One endpoint: ready once a ping to 1.1.1.1 comes back through the tunnel (wireproxy's /readyz with CheckAlive;
 *  without CheckAlive it always says ready). Returns its SOCKS and HTTP ports, or null after 4 seconds. */
async function tryWARP(bin, acct, endpoint, g) {
  const socks = await freePort(), info = await freePort(), http = await freePort();
  superseded(g);
  const conf = path.join(dir(), 'warp.conf');
  fs.writeFileSync(conf, [
    '[Interface]', `PrivateKey = ${acct.privateKey}`, `Address = ${acct.address4}/32`, `Address = ${acct.address6}/128`,
    `DNS = ${getDNS()}`, 'MTU = 1280', 'CheckAlive = 1.1.1.1', 'CheckAliveInterval = 3', '',
    '[Peer]', `PublicKey = ${acct.peerKey}`, 'AllowedIPs = 0.0.0.0/0, ::/0', `Endpoint = ${endpoint}`, 'PersistentKeepalive = 25', '',
    '[Socks5]', `BindAddress = 127.0.0.1:${socks}`, '',
    '[http]', `BindAddress = 127.0.0.1:${http}`, '',
  ].join('\n'), { mode: 0o600 });
  superseded(g);
  const p = launch(bin, ['-s', '-c', conf, '-i', `127.0.0.1:${info}`]);
  for (const end = Date.now() + 4000; Date.now() < end;) {
    if (p.exitCode !== null || p.failed) throw new Error('the tunnel stopped.');
    if (await get(`http://127.0.0.1:${info}/readyz`) === 200) { watch(p, info); return { socks, http }; }
    await sleep(250);
  }
  await stop();
  return null;
}

/** While connected: when pings through the tunnel stop for about 30 seconds, connect again. After sleep (wake()), at
 *  once: three checks 2 seconds apart. */
let checkNow = null;
function watch(p, info) {
  let misses = 0;
  const check = async () => {
    if (child !== p) return clearInterval(t);
    misses = await get(`http://127.0.0.1:${info}/readyz`) === 200 ? 0 : misses + 1;
    if (misses >= 3 && child === p) { clearInterval(t); down = true; status = 'Reconnecting… Pages wait until the VPN is back.'; onChange(); restart(); }
  };
  const t = setInterval(check, 10000);
  checkNow = async () => { for (let i = 0; i < 3 && child === p && misses < 3; i++) { if (i) await sleep(2000); await check(); if (!misses) return; } };
}

/** The computer woke up: a tunnel that's up is checked now; one that's down, waiting to try again, tries now. */
function wake() {
  if (off()) return;
  if (!child && down) { clearTimeout(retryTimer); restart(); } else if (port && checkNow) checkNow();
}

async function startTor() {
  const bin = helper('tor');
  if (!bin) throw new Error('the Tor component is missing.');
  const g = generation;
  const socks = await freePort(), http = await freePort();
  superseded(g);
  const data = path.join(dir(), 'Tor');
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  let ready = false, tail = '';
  const p = launch(bin, ['--SocksPort', `127.0.0.1:${socks}`, '--HTTPTunnelPort', `127.0.0.1:${http}`, '--DataDirectory', data, '--ClientOnly', '1',
    '--Log', 'notice stdout', '--AvoidDiskWrites', '1',
    '__OwningControllerProcess', String(process.pid),   // Tor exits by itself if the browser is killed
    ...LOCAL ? ['--DisableNetwork', '1'] : []],
    d => { tail = (tail + d).slice(-4096); if (tail.includes('Bootstrapped 100%')) ready = true; });
  // Ready when Tor reports "Bootstrapped 100%"; the first start builds its circuits, so allow a minute.
  for (const end = Date.now() + 60000; Date.now() < end;) {
    if (p.exitCode !== null || p.failed) throw new Error('Tor stopped.');
    if (ready) return { socks, http };
    await sleep(500);
  }
  throw new Error("Tor couldn't connect (it may be blocked on this network).");
}

// Points the browser at the tunnel when it's up. With the VPN off, straight out (secure DNS still applies); with it on
// but not up, at a proxy that answers nothing, so pages fail instead of going around the VPN.
const HOLD = 'socks5://127.0.0.1:9';
const route = () => port ? { proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<local>' }
  : off() ? { mode: 'direct' } : { proxyRules: HOLD, proxyBypassRules: '<local>' };
function apply() {
  for (const s of sessions) { s.setProxy(route()); s.closeAllConnections?.(); }
}

/** Ends the helper; the promise settles when it has exited (at most 3 seconds), so a new one can take its files. */
function stop() {
  stopping = true;
  const p = child;
  child = null; port = httpPort = 0;
  if (!p || p.exitCode !== null || p.failed) return Promise.resolve();
  const gone = new Promise(r => { p.once('exit', r); setTimeout(r, 3000); });
  try { p.kill(); } catch {}
  return gone;
}

let generation = 0;
const superseded = g => { if (g !== generation) throw new Error('superseded'); };   // restart() drops a stale attempt quietly
async function restart() {
  const g = ++generation;   // a newer restart (the setting changed again) wins; this one then stops quietly
  await stop();
  if (g !== generation) return;
  const mode = getMode();
  if (off()) { down = false; status = 'Off'; apply(); onChange(); return; }
  status = mode === 'tor' ? 'Connecting to Tor (can take up to a minute)…' : 'Connecting…';
  onChange();
  try {
    const p = mode === 'tor' ? await startTor() : await startWARP();
    if (g !== generation) return;
    port = p.socks;
    httpPort = p.http;
    down = false;
    status = mode === 'tor' ? 'Connected through Tor' : 'Connected through Cloudflare WARP';
  } catch (e) {
    if (g !== generation) return;
    await stop();
    if (g !== generation) return;
    down = true;
    status = `Not connected: ${e.message} Pages wait until the VPN connects: retry, or turn the VPN off.`;
  }
  apply();
  onChange();
}

/** Before the first page: with the VPN on, every request waits on a proxy that answers nothing until restart() decides. */
function hold(s, opts) {
  sessions = [s]; getMode = opts.mode; getDNS = opts.dns; onChange = opts.changed;
  endStale();
  return off() ? Promise.resolve() : s.setProxy({ proxyRules: HOLD, proxyBypassRules: '<local>' });
}

/** Puts another session (the private tabs') on the same route, and keeps it there; resolves once it is. */
function attach(s) { sessions.push(s); return s.setProxy(route()); }
function detach(s) { sessions = sessions.filter(x => x !== s); }

/** down: the VPN is on but its tunnel isn't up (it failed, or dropped and is reconnecting), so pages are held. */
/** httpPort: the tunnel's local HTTP proxy while it is up, else 0; off: whether the VPN is turned off. */
module.exports = { MODES, hold, attach, detach, restart, stop, wake, status: () => status, running: () => port !== 0, down: () => down, httpPort: () => httpPort, off, helper };
