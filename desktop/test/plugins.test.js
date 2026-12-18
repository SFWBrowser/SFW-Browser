// Plugins: manifests, settings, state, the helpers' route and aria2's command line. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib');

const FAST = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'fast-downloads', 'plugin.json'), 'utf8'));

test('the Fast Downloads manifest is valid and official when the host has its module', () => {
  const m = lib.pluginManifest(FAST, 'fast-downloads', true);
  assert.equal(m.id, 'fast-downloads');
  assert.equal(m.official, true);
  assert.equal(m.defaultEnabled, true);
  assert.deepEqual(m.permissions, ['downloads', 'helper']);
  assert.deepEqual(m.settings.map(s => s.key), ['split', 'torrents']);
  assert.equal(m.helpers.aria2c.win, 'aria2c.exe');
  assert.equal(m.popup, 'popup.html');
  for (const f of [m.icon, m.popup, 'popup.js', 'popup.css']) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'plugins', 'fast-downloads', f)), f);
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'fast-downloads', 'icon.svg'), 'utf8'), /currentColor/);
});

test('manifests: id must match the folder; plugins without a host module lose official rights', () => {
  assert.equal(lib.pluginManifest(FAST, 'other', true), null);
  assert.equal(lib.pluginManifest({ ...FAST, id: 'Bad_Id' }, 'Bad_Id', true), null);
  assert.equal(lib.pluginManifest({ ...FAST, name: '' }, 'fast-downloads', true), null);
  assert.equal(lib.pluginManifest(null, 'x', false), null);
  const third = lib.pluginManifest({ ...FAST, id: 'my-tool', permissions: ['downloads', 'helper', 'storage', 'activeTab'] }, 'my-tool', false);
  assert.equal(third.official, false);
  assert.deepEqual(third.permissions, ['storage', 'activeTab']);
  assert.deepEqual(third.helpers, {});
  assert.equal(lib.pluginManifest({ id: 'x', name: 'X' }, 'x', false).defaultEnabled, false, 'off unless the manifest says otherwise');
  assert.equal(lib.pluginManifest({ id: 'x', name: 'X', popup: '../../main.js', icon: '/etc/passwd' }, 'x', false).popup, null);
  assert.equal(lib.pluginManifest({ id: 'x', name: 'X', icon: '/etc/passwd' }, 'x', false).icon, null);
  assert.equal(lib.pluginManifest({ id: 'x', name: 'X', popup: 'ui/popup.html' }, 'x', false).popup, 'ui/popup.html');
});

test('settings and on/off: saved values when they fit, defaults otherwise', () => {
  const m = lib.pluginManifest(FAST, 'fast-downloads', true);
  assert.deepEqual(lib.pluginSettings(m, undefined), { split: 8, torrents: false });
  assert.deepEqual(lib.pluginSettings(m, { split: 4, torrents: true }), { split: 4, torrents: true });
  assert.deepEqual(lib.pluginSettings(m, { split: 99, torrents: 'yes' }), { split: 16, torrents: false });
  assert.deepEqual(lib.pluginSettings(m, { split: 0 }), { split: 1, torrents: false });
  assert.deepEqual(lib.pluginSettings(m, { split: 'x' }), { split: 8, torrents: false });
  assert.equal(lib.pluginEnabled(m, undefined), true);
  assert.equal(lib.pluginEnabled(m, { enabled: false }), false);
  assert.equal(lib.pluginEnabled(m, { enabled: 'no' }), true);
});

test("helpers take the pages' route: VPN up through its proxy, down held, off direct", () => {
  assert.deepEqual(lib.helperRoute(true, 0, 'off'), { hold: false, proxy: null, tor: false });
  assert.deepEqual(lib.helperRoute(false, 0, 'warp'), { hold: true, proxy: null, tor: false });
  assert.deepEqual(lib.helperRoute(false, 4321, 'warp'), { hold: false, proxy: 'http://127.0.0.1:4321', tor: false });
  assert.deepEqual(lib.helperRoute(false, 4321, 'tor'), { hold: false, proxy: 'http://127.0.0.1:4321', tor: true });
  assert.deepEqual(lib.helperRoute(false, 0, 'tor'), { hold: true, proxy: null, tor: true });
});

test('aria2: RPC on 127.0.0.1 with a secret, resumable, torrents only when allowed', () => {
  const base = { port: 6801, secret: 's3cret', dir: '/d', session: '/u/aria2.session', resume: false, split: 8, proxy: null, torrents: false, pid: 42 };
  const a = lib.aria2Args(base);
  for (const x of ['--enable-rpc=true', '--rpc-listen-all=false', '--rpc-listen-port=6801', '--rpc-secret=s3cret', '--continue=true', '--split=8',
    '--max-connection-per-server=8', '--save-session=/u/aria2.session', '--seed-time=0', '--stop-with-process=42', '--pause=true',
    '--follow-torrent=false', '--enable-dht=false', '--enable-peer-exchange=false', '--bt-enable-lpd=false', '--dir=/d']) assert.ok(a.includes(x), x);
  assert.ok(!a.some(x => x.startsWith('--input-file') || x.startsWith('--all-proxy') || x.startsWith('--ca-certificate')));
  const b = lib.aria2Args({ ...base, resume: true, proxy: 'http://127.0.0.1:9000', torrents: true, split: 20, caBundle: '/etc/ssl/cert.pem' });
  for (const x of ['--input-file=/u/aria2.session', '--all-proxy=http://127.0.0.1:9000', '--proxy-method=tunnel', '--follow-torrent=true',
    '--enable-dht=true', '--max-connection-per-server=16', '--ca-certificate=/etc/ssl/cert.pem']) assert.ok(b.includes(x), x);
});

test("aria2's status becomes the popup's", () => {
  assert.deepEqual(lib.aria2Item({ status: 'active', completedLength: '50', totalLength: '200', downloadSpeed: '10' }),
    { state: 'active', done: 50, total: 200, speed: 10, error: '' });
  assert.deepEqual(lib.aria2Item({ status: 'paused', completedLength: '50', totalLength: '200', downloadSpeed: '10' }),
    { state: 'paused', done: 50, total: 200, speed: 0, error: '' });
  assert.equal(lib.aria2Item({ status: 'error', errorCode: '3', errorMessage: 'Resource not found' }).error, 'Resource not found');
  assert.equal(lib.aria2Item({ status: 'error', errorCode: '3' }).error, 'Error 3');
  assert.equal(lib.aria2Item({ status: 'removed' }).state, 'removed');
});

test("aria2's session: the global proxy, retry and torrent options it copied into each download are taken out", () => {
  const saved = ['http://127.0.0.1:1/a.bin\t', ' gid=0123456789abcdef', ' max-tries=3', ' dir=/d', ' out=a.bin', ' split=4',
    ' all-proxy=http://127.0.0.1:9/', ' proxy-method=tunnel', ' follow-torrent=false', ' header=Cookie: a=b', 'magnet:?xt=urn:btih:00', ' gid=fedcba9876543210', ' retry-wait=5', ''].join('\n');
  assert.equal(lib.aria2Session(saved), ['http://127.0.0.1:1/a.bin\t', ' gid=0123456789abcdef', ' dir=/d', ' out=a.bin', ' split=4',
    ' header=Cookie: a=b', 'magnet:?xt=urn:btih:00', ' gid=fedcba9876543210', ''].join('\n'));
});
