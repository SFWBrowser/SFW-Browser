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

const VIDEO = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'video-downloader', 'plugin.json'), 'utf8'));
test('the Video Downloader manifest is valid and off by default; its helpers are downloaded, not bundled', () => {
  const m = lib.pluginManifest(VIDEO, 'video-downloader', true);
  assert.equal(m.official, true);
  assert.equal(m.defaultEnabled, false);
  assert.deepEqual(m.helpers, {});
  assert.match(m.description, /yt-dlp \(Unlicense\) and FFmpeg \(LGPL\)/);
  for (const f of [m.icon, m.popup, 'popup.js', 'popup.css', 'page.js']) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'plugins', 'video-downloader', f)), f);
  // No em dash anywhere in the plugin's text.
  for (const f of fs.readdirSync(path.join(__dirname, '..', '..', 'plugins', 'video-downloader'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'video-downloader', f), 'utf8'), /\u2014/, f);
  }
});

test("Video Downloader's menu from yt-dlp -J: the best, each height, audio only; protected formats don't count", () => {
  const hls = { title: 'T', formats: [{ format_id: 'hls-180', height: 180, vcodec: 'avc1' }, { format_id: 'hls-360', height: 360 },
    { format_id: 'a', vcodec: 'none', acodec: 'mp4a' }, { format_id: 'drm', height: 1080, has_drm: true }] };
  assert.deepEqual(lib.videoOptions(hls), [{ key: 'best', label: 'Best (360p)' }, { key: '360', label: '360p' }, { key: '180', label: '180p' },
    { key: 'audio', label: 'Audio only' }]);
  assert.deepEqual(lib.videoOptions({ url: 'http://x/v.mp4', ext: 'mp4' }), [{ key: 'best', label: 'Best quality' }]);
  assert.deepEqual(lib.videoOptions({ formats: [{ height: 720 }] }), [{ key: 'best', label: 'Best (720p)' }]);
  assert.equal(lib.videoOptions({ url: 'http://x/master.txt', ext: 'unknown_video' }), null); // a refusal page, not a video
  assert.equal(lib.videoOptions({ formats: [{ height: 720, has_drm: true }] }), null);
  assert.equal(lib.videoOptions({}), null);
  assert.equal(lib.videoFormat('720'), 'bv*[height<=720]+ba/b[height<=720]');
  assert.equal(lib.videoFormat('audio'), 'ba');
  assert.equal(lib.videoFormat('best'), 'bv*+ba/b');
  assert.equal(lib.videoFormat('1; rm -rf'), 'bv*+ba/b');
  assert.ok(lib.drmSite('https://www.netflix.com/watch/1') && lib.drmSite('https://disneyplus.com/x') && !lib.drmSite('https://notnetflix.com/'));
});

test("yt-dlp's command line: no user config or plugins, always an explicit proxy, download with progress lines", () => {
  const a = lib.ytdlpArgs({ url: 'https://v.test/w?v=1', ffmpeg: '/h/ffmpeg', cache: '/d/c', proxy: null });
  assert.deepEqual(a.slice(0, 2), ['--ignore-config', '--no-plugin-dirs']);
  assert.equal(a[a.indexOf('--proxy') + 1], '', 'VPN off: an empty proxy, so none comes from the environment');
  assert.deepEqual(a.slice(-3), ['-J', '--', 'https://v.test/w?v=1']);
  const d = lib.ytdlpArgs({ url: '-x', ffmpeg: 'f', cache: 'c', proxy: 'http://127.0.0.1:5', cookies: '/t/c.txt', key: '360', dir: '/v/p' });
  assert.equal(d[d.indexOf('--proxy') + 1], 'http://127.0.0.1:5');
  assert.equal(d[d.indexOf('--cookies') + 1], '/t/c.txt');
  assert.ok(!d.includes('--add-headers'));
  const own = lib.ytdlpArgs({ url: 'https://v.test/master.txt', ffmpeg: 'f', cache: 'c', proxy: '', referer: 'https://v.test/w' });
  assert.equal(own[own.indexOf('--add-headers') + 1], 'Accept:*/*', "the video's own address is asked for as a player does");
  assert.equal(lib.videoFileName(' ../A: "B"/C?\n | Ünlü 11. Bölüm. '), 'A B C Ünlü 11. Bölüm');
  assert.equal(lib.videoFileName('...'), '');
  assert.ok(Buffer.byteLength(lib.videoFileName('ş'.repeat(200))) <= 120);
  assert.equal(d[d.indexOf('-f') + 1], 'bv*[height<=360]+ba/b[height<=360]');
  assert.equal(d[d.indexOf('-P') + 1], '/v/p');
  assert.deepEqual(d.slice(-2), ['--', '-x'], 'the address can never be read as an option');
  assert.deepEqual(lib.ytdlpProgress('SFWB 1024 4096 NA 512.5'), { done: 1024, total: 4096, speed: 513 });
  assert.deepEqual(lib.ytdlpProgress('SFWB 10 NA 900.4 NA'), { done: 10, total: 900, speed: 0 });
  assert.equal(lib.ytdlpProgress('[download] 5%'), null);
  assert.equal(lib.netscapeCookies([{ domain: '.v.test', path: '/', secure: true, expirationDate: 1.9e9, name: 'a', value: 'b' },
    { domain: 'v.test', name: 'c', value: 'd' }, { domain: 'v.test', name: 'bad', value: 'x\ty' }]),
  '# Netscape HTTP Cookie File\n.v.test\tTRUE\t/\tTRUE\t1900000000\ta\tb\nv.test\tFALSE\t/\tFALSE\t0\tc\td\n');
  assert.deepEqual(lib.byteRange('bytes=0-', 100), [0, 99]);
  assert.deepEqual(lib.byteRange('bytes=10-19', 100), [10, 19]);
  assert.deepEqual(lib.byteRange('bytes=-10', 100), [90, 99]);
  assert.equal(lib.byteRange('bytes=200-', 100), null);
  assert.equal(lib.byteRange(null, 100), null);
  assert.match(lib.offlinePage('<b>"x"</b>', 'ab12'), /<title>&#60;b&#62;&#34;x&#34;&#60;\/b&#62;<\/title>.*src="\/ab12\/video"/s);
});

test("Video Downloader's helpers: pinned per platform, the same in both apps, from the project's own release", () => {
  const H = lib.VIDEO_HELPERS;
  assert.equal(H.base, 'https://github.com/SFWBrowser/SFW-Browser/releases/download/helpers-video-1/');
  assert.deepEqual(Object.keys(H.platforms), ['mac', 'win-x64', 'linux-x64']);
  for (const p of Object.values(H.platforms)) {
    assert.deepEqual(Object.keys(p), ['yt-dlp', 'ffmpeg']);
    for (const f of Object.values(p)) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
      assert.ok(Number.isInteger(f.size) && f.size > 1e6, f.file);
      assert.match(f.file, /^[\w.-]+\.tar\.gz$/);
    }
  }
  assert.equal(lib.videoPlatform('darwin', 'arm64'), 'mac');
  assert.equal(lib.videoPlatform('darwin', 'x64'), 'mac');
  assert.equal(lib.videoPlatform('win32', 'x64'), 'win-x64');
  assert.equal(lib.videoPlatform('linux', 'x64'), 'linux-x64');
  assert.equal(H.platforms[lib.videoPlatform('linux', 'arm64')], undefined);
  // The macOS app's table (videodownloader.swift) is the same.
  const swift = fs.readFileSync(path.join(__dirname, '..', '..', 'videodownloader.swift'), 'utf8');
  assert.ok(swift.includes(`static var helpersVersion = "${H.version}"`));
  assert.ok(swift.includes(`URL(string: "${H.base}")`));
  for (const [name, f] of Object.entries(H.platforms.mac)) {
    assert.ok(swift.includes(`Archive(name: "${name}", file: "${f.file}", size: ${f.size},\n                sha256: "${f.sha256}", exe: "${f.exe}")`), name);
  }
});
