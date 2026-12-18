// Starts the app with the VPN on and checks from its own session that traffic leaves through WARP, then through Tor.
// Needs the internet and the helpers (npm run helpers). PLAYWRIGHT=<path to playwright> node test/vpn.e2e.js
const fs = require('fs'), os = require('os'), path = require('path');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright');

let fails = 0;
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };

async function run(mode, url) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-vpn-'));
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ importOffered: true, panicSetUp: true, panicShortcut: 'Alt+Shift+Z', vpn: mode }));
  const app = await _electron.launch({ executablePath: require(path.join(__dirname, '..', 'node_modules', 'electron')), args: [path.join(__dirname, '..')], env: { ...process.env, SFWB_USER_DATA: data, SFWB_HEADLESS: '1' } });
  await app.firstWindow({ timeout: 90000 });
  // The window opens at once; until the tunnel is up, requests fail on purpose (nothing goes out around it).
  let text = '', blocked = false;
  for (const end = Date.now() + 90000; Date.now() < end;) {
    try { text = await app.evaluate(async ({ session }, u) => (await session.defaultSession.fetch(u + (u.includes('?') ? '&' : '?') + Date.now())).text(), url); break; }
    catch (e) { if (/PROXY_CONNECTION_FAILED/.test(e.message)) blocked = true; await new Promise(r => setTimeout(r, 500)); }
  }
  if (mode !== 'off') check(blocked || /warp=on|IsTor":true/.test(text), mode + ': nothing went out before the tunnel was up');
  if (mode === 'warp') {
    // Settings changed several times quickly: the last restart wins and ends connected.
    const st = await app.evaluate(async (_, f) => { const v = process.mainModule.require(f); v.restart(); v.restart(); await v.restart(); return v.status(); },
      path.join(__dirname, '..', 'vpn.js'));
    check(/^Connected/.test(st), 'three quick restarts end connected: ' + st);
    // A network that blocks WARP's usual port: the endpoint it remembered doesn't answer, so it tries the others.
    const fell = await app.evaluate(async (_, [f, data]) => {
      const fs = process.mainModule.require('fs'), p = process.mainModule.require('path').join(data, 'warp.json'), a = JSON.parse(fs.readFileSync(p, 'utf8'));
      fs.writeFileSync(p, JSON.stringify({ ...a, endpoint: a.endpoint.split(':')[0] + ':9' }));
      const v = process.mainModule.require(f);
      await v.restart();
      return [v.status(), JSON.parse(fs.readFileSync(p, 'utf8')).endpoint];
    }, [path.join(__dirname, '..', 'vpn.js'), data]);
    check(/^Connected/.test(fell[0]) && !fell[1].endsWith(':9'), 'a blocked endpoint falls back to another: ' + fell.join(', '));
    const webrtc = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map(w => w.getWebRTCIPHandlingPolicy()));
    check(webrtc.length && webrtc.every(p => p === 'disable_non_proxied_udp'), 'WebRTC stays inside the proxy: ' + [...new Set(webrtc)]);
  }
  await app.close();
  fs.rmSync(data, { recursive: true, force: true });
  return text;
}

(async () => {
  const warp = await run('warp', 'https://www.cloudflare.com/cdn-cgi/trace');
  check(/warp=on/.test(warp), 'WARP: ' + (warp.match(/warp=\w+/) || ['?'])[0]);
  const tor = await run('tor', 'https://check.torproject.org/api/ip');
  check(/"IsTor":true/.test(tor), 'Tor: ' + tor.trim());
  const off = await run('off', 'https://www.cloudflare.com/cdn-cgi/trace');
  check(/warp=off/.test(off), 'off: ' + (off.match(/warp=\w+/) || ['?'])[0]);
  console.log(fails ? fails + ' failed' : 'all passed');
  process.exit(fails ? 1 : 0);
})();
