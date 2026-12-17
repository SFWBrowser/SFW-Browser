// The importer, against fake browser profiles in a temporary folder: discovery (Windows and Linux layouts),
// Chromium's AES-GCM and AES-CBC values, Firefox's databases, and databases still in WAL mode. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const imp = require('../import');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-import-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const db = (p, sql) => { fs.mkdirSync(path.dirname(p), { recursive: true }); const d = new DatabaseSync(p); d.exec(sql); return d; };

const KEY = crypto.randomBytes(32);   // stands in for the DPAPI-protected key in Local State
function gcm(text, tag = 'v10') {
  const nonce = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, nonce);
  const body = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([Buffer.from(tag), nonce, body, c.getAuthTag()]);
}
const toChrome = ms => (BigInt(ms) * 1000n + 11644473600000000n).toString();   // microseconds since 1601
const future = Date.now() + 86400e3, past = Date.now() - 86400e3;

// Windows: %LOCALAPPDATA% and %APPDATA%
const local = path.join(root, 'win', 'Local'), roaming = path.join(root, 'win', 'Roaming');
const chrome = path.join(local, 'Google', 'Chrome', 'User Data');
put(path.join(chrome, 'Local State'), JSON.stringify({
  profile: { info_cache: { Default: { name: 'Person 1' }, 'Profile 2': { name: 'Work' }, 'Profile 9': { name: 'Gone' } } },
  os_crypt: { encrypted_key: Buffer.concat([Buffer.from('DPAPI'), Buffer.from('opaque')]).toString('base64') },
}));
put(path.join(chrome, 'Default', 'Bookmarks'), JSON.stringify({ roots: {
  bookmark_bar: { name: 'Bookmarks bar', children: [
    { type: 'url', name: 'Tube', url: 'https://youtube.com/' },
    { type: 'folder', name: 'News', children: [{ type: 'url', name: 'HN', url: 'https://news.ycombinator.com/' }] }] },
  other: { name: 'Other bookmarks', children: [{ type: 'url', name: 'X', url: 'https://x.org/' }] },
} }));
db(path.join(chrome, 'Default', 'History'), `CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER, hidden INTEGER);
  INSERT INTO urls VALUES ('https://a.com/', 'A', ${toChrome(Date.UTC(2026, 0, 2))}, 0), ('https://hidden.com/', 'H', ${toChrome(Date.now())}, 1);`).close();
{
  const d = db(path.join(chrome, 'Default', 'Network', 'Cookies'), `CREATE TABLE meta (key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');
    CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER,
      is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);`);
  const ins = d.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const hashed = (host, v) => Buffer.concat([crypto.createHash('sha256').update(host).digest(), Buffer.from(v)]);
  ins.run('.example.com', 'sid', '', gcm(hashed('.example.com', 'secret-session')), '/', toChrome(future), 1, 1, 1);
  ins.run('host.example.com', 'plain', 'visible', Buffer.alloc(0), '/app', 0, 0, 0, -1);
  ins.run('.expired.com', 'old', '', gcm(hashed('.expired.com', 'x')), '/', toChrome(past), 1, 0, 0);
  ins.run('.locked.com', 'ab', '', Buffer.concat([Buffer.from('v20'), crypto.randomBytes(40)]), '/', toChrome(future), 1, 0, 0);
  ins.run('.bad.com', 'bad', '', Buffer.concat([Buffer.from('v10'), crypto.randomBytes(40)]), '/', toChrome(future), 1, 0, 0);
  d.close();
}
{
  const d = db(path.join(chrome, 'Default', 'Login Data'), 'CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER);');
  const ins = d.prepare('INSERT INTO logins VALUES (?, ?, ?, ?)');
  ins.run('https://example.com/login', 'alice', gcm('hunter2'), 0);
  ins.run('https://never.com/', '', Buffer.alloc(0), 1);
  ins.run('https://locked.com/', 'bob', Buffer.concat([Buffer.from('v20'), crypto.randomBytes(30)]), 0);
  d.close();
}
db(path.join(chrome, 'Profile 2', 'History'), 'CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER, hidden INTEGER);').close();
// Opera keeps its one profile in the root folder, under %APPDATA%.
db(path.join(roaming, 'Opera Software', 'Opera Stable', 'History'), 'CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER, hidden INTEGER);').close();
// Firefox: profiles.ini plus a profile folder it doesn't list.
const ff = path.join(roaming, 'Mozilla', 'Firefox');
put(path.join(ff, 'profiles.ini'), '[General]\nStartWithLastProfile=1\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abcd.default-release\n\n[Profile1]\nName=empty\nIsRelative=1\nPath=Profiles/none.empty\n');
const places = db(path.join(ff, 'Profiles', 'abcd.default-release', 'places.sqlite'), `
  CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_date INTEGER, hidden INTEGER);
  CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, title TEXT);
  PRAGMA journal_mode = WAL;
  INSERT INTO moz_places VALUES (1, 'https://mozilla.org/', 'Mozilla', ${Date.UTC(2026, 1, 3) * 1000}, 0), (2, 'place:sort=8', NULL, NULL, 0);
  INSERT INTO moz_bookmarks VALUES (10, 2, NULL, 1, 'toolbar'), (11, 1, 1, 10, 'Moz');`);   // left open: its rows are still only in the -wal file
db(path.join(ff, 'Profiles', 'abcd.default-release', 'cookies.sqlite'), `
  CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER);
  INSERT INTO moz_cookies VALUES ('.mozilla.org', 'ff', 'v1', '/', ${future}, 1, 0, 2), ('.mozilla.org', 'gone', 'v', '/', ${Math.floor(past / 1000)}, 0, 0, 0);`).close();
fs.mkdirSync(path.join(ff, 'Profiles', 'zzzz.other'), { recursive: true });
db(path.join(ff, 'Profiles', 'zzzz.other', 'places.sqlite'), 'CREATE TABLE moz_places (id INTEGER);').close();

// Linux: ~/.config and ~/.mozilla
const home = path.join(root, 'linux');
put(path.join(home, '.config', 'google-chrome', 'Default', 'Bookmarks'), JSON.stringify({ roots: {} }));
put(path.join(home, '.config', 'google-chrome', 'Local State'), '{}');
put(path.join(home, '.mozilla', 'firefox', 'profiles.ini'), '[Profile0]\nName=default\nIsRelative=1\nPath=x1.default\n');
db(path.join(home, '.mozilla', 'firefox', 'x1.default', 'places.sqlite'), 'CREATE TABLE moz_places (id INTEGER);').close();
put(path.join(home, '.zen', 'profiles.ini'), '[Profile0]\nName=z\nIsRelative=0\nPath=' + path.join(home, 'elsewhere', 'zen-profile') + '\n');
db(path.join(home, 'elsewhere', 'zen-profile', 'places.sqlite'), 'CREATE TABLE moz_places (id INTEGER);').close();

const winSources = () => imp.discover({ platform: 'win32', home: path.join(root, 'nohome'), env: { LOCALAPPDATA: local, APPDATA: roaming } });

test('discovery: Windows profiles, names from Local State and profiles.ini', () => {
  const s = winSources();
  assert.deepEqual(s.map(x => x.name), ['Chrome: Person 1', 'Chrome: Work', 'Opera', 'Firefox: default-release', 'Firefox: other']);
  assert.equal(s[0].profile, path.join(chrome, 'Default'));
  assert.equal(s[0].root, chrome);
  assert.equal(s[2].profile, path.join(roaming, 'Opera Software', 'Opera Stable'));
  assert.equal(s[3].engine, 'firefox');
  assert.match(imp.unsupported(s[3], 'passwords'), /CSV/);
  assert.equal(imp.unsupported(s[0], 'passwords'), null);
});

test('discovery: Linux folders, relative and absolute profile paths', () => {
  const s = imp.discover({ platform: 'linux', home, env: {} });
  assert.deepEqual(s.map(x => [x.name, x.engine]), [['Chrome', 'chromium'], ['Firefox', 'firefox'], ['Zen', 'firefox']]);
  assert.equal(s[2].profile, path.join(home, 'elsewhere', 'zen-profile'));
  assert.equal(s[0].keyring, 'chrome');
});

test('default browser ids map to names', () => {
  for (const [id, name] of [['ChromeHTML', 'Chrome'], ['MSEdgeHTM', 'Edge'], ['BraveHTML', 'Brave'], ['FirefoxURL-308046B0AF4A39CB', 'Firefox'],
    ['Opera GXStable', 'Opera GX'], ['OperaStable', 'Opera'], ['VivaldiHTM.ABC', 'Vivaldi'], ['ChromiumHTM.XYZ', 'Chromium'],
    ['google-chrome.desktop\n', 'Chrome'], ['firefox_firefox.desktop', 'Firefox'], ['zen.desktop', 'Zen'], ['librewolf.desktop', 'LibreWolf'],
    ['microsoft-edge.desktop', 'Edge'], ['something-else.desktop', null]]) {
    assert.equal(imp.browserFromId(id), name, id);
  }
});

test('Chromium on Windows: bookmarks, history, AES-GCM cookies and passwords; app-bound values counted', async () => {
  const src = winSources()[0];
  const steps = [];
  const r = await imp.read(src, ['bookmarks', 'history', 'cookies', 'passwords'], { keys: { gcm: KEY }, progress: (t, f) => steps.push(f) });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.bookmarks, [
    { title: 'Tube', url: 'https://youtube.com/', folder: 'Bookmarks bar' },
    { title: 'HN', url: 'https://news.ycombinator.com/', folder: 'Bookmarks bar/News' },
    { title: 'X', url: 'https://x.org/', folder: 'Other bookmarks' }]);
  assert.deepEqual(r.history, [{ url: 'https://a.com/', title: 'A', date: Date.UTC(2026, 0, 2) }]);
  const sid = r.cookies.find(c => c.name === 'sid');
  assert.equal(sid.value, 'secret-session', 'decrypted, domain hash stripped');
  assert.equal(sid.domain, '.example.com');
  assert.equal(sid.url, 'https://example.com/');
  assert.equal(sid.sameSite, 'lax');
  assert.ok(Math.abs(sid.expirationDate - future / 1000) < 2);
  const plain = r.cookies.find(c => c.name === 'plain');
  assert.deepEqual(plain, { url: 'http://host.example.com/app', name: 'plain', value: 'visible', path: '/app', secure: false, httpOnly: false, sameSite: 'unspecified' });
  assert.equal(r.cookies.length, 2, 'expired, app-bound and undecryptable cookies left out');
  assert.deepEqual(r.logins, [{ url: 'https://example.com/login', username: 'alice', password: 'hunter2' }]);
  assert.equal(r.appBound, 2);
  assert.equal(r.unreadable, 1);
  assert.equal(steps.at(-1), 1);
});

test('Chromium values: GCM and Linux CBC', () => {
  assert.equal(imp.decryptValue(gcm('hello', 'v11'), { gcm: KEY }).toString(), 'hello');
  assert.equal(imp.decryptValue(gcm('hello'), { gcm: crypto.randomBytes(32) }), null, 'wrong key');
  assert.deepEqual(imp.decryptValue(Buffer.from('v20xxxxxxxxxxxxxxxxxxxxxxxxxxxxx'), { gcm: KEY }), { appBound: true });
  const v10 = crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
  const c = crypto.createCipheriv('aes-128-cbc', v10, Buffer.alloc(16, 0x20));
  const blob = Buffer.concat([Buffer.from('v10'), c.update('linux-cookie'), c.final()]);
  assert.equal(imp.decryptValue(blob, { v10 }).toString(), 'linux-cookie');
  assert.equal(imp.decryptValue(Buffer.concat([Buffer.from('v11'), blob.subarray(3)]), { v10 }), null, 'no keyring key');
});

test('Firefox: history, bookmarks and cookies, reading a database still in WAL mode', async () => {
  const src = winSources()[3];
  const r = await imp.read(src, ['bookmarks', 'history', 'cookies', 'passwords'], {});
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.history, [{ url: 'https://mozilla.org/', title: 'Mozilla', date: Date.UTC(2026, 1, 3) }]);
  assert.deepEqual(r.bookmarks, [{ title: 'Moz', url: 'https://mozilla.org/', folder: 'toolbar' }]);
  assert.equal(r.cookies.length, 1);
  assert.equal(r.cookies[0].sameSite, 'strict');
  assert.equal(r.cookies[0].value, 'v1');
  assert.deepEqual(r.logins, [], 'Firefox passwords come through a CSV');
  places.close();
});

test('missing files are reported, not thrown', async () => {
  const r = await imp.read(winSources()[1], ['bookmarks', 'history'], {});
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /^bookmarks: Bookmarks not found/);
});
