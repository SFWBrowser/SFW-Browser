// Completion, ad blocker allow list, password CSV and panic key checks. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib');

const history = ['https://www.youtube.com/watch?v=1', 'http://old.example.org/page', 'https://github.com/electron/electron'];

test('completion: site names first, full address once a / is typed', () => {
  assert.equal(lib.complete('you', history), 'tube.com');
  assert.equal(lib.complete('YOU', history), 'tube.com');
  assert.equal(lib.complete('youtube.com/w', history), 'atch?v=1');
  assert.equal(lib.complete('old', history), '.example.org');
  assert.equal(lib.complete('youtube.com', history), null, 'nothing left to add');
  assert.equal(lib.complete('two words', history), null);
  assert.equal(lib.complete('', history), null);
  assert.equal(lib.complete('zzz', history), null);
  assert.equal(lib.complete('git', ['https://gitlab.com/', ...history]), 'lab.com', 'earlier candidates (bookmarks) win');
});

test('address bar: known sites keep their scheme, words search Google', () => {
  assert.equal(lib.toURL('plain.example.net', ['http://plain.example.net/']), 'http://plain.example.net/');
  assert.equal(lib.toURL('old.example.org', history), 'https://old.example.org', 'only an exact match reuses a known address');
  assert.equal(lib.urlFor('old.example.org/page', history), 'http://old.example.org/page');
  assert.equal(lib.toURL('github.com/electron/electron', history), 'https://github.com/electron/electron');
  assert.equal(lib.toURL('news.ycombinator.com', history), 'https://news.ycombinator.com');
  assert.equal(lib.toURL('cats and dogs', []), 'https://www.google.com/search?q=cats%20and%20dogs');
  assert.equal(lib.toURL('localhost', []), 'https://www.google.com/search?q=localhost');
  assert.equal(lib.toURL('http://127.0.0.1:8080/x', []), 'http://127.0.0.1:8080/x');
  assert.equal(lib.toURL('sfwb://history', []), 'sfwb://history');
  assert.equal(lib.toURL('   ', []), null);
});

test('ad blocker: allow list covers subdomains, off switch wins', () => {
  assert.equal(lib.site('https://www.Example.com/a'), 'example.com');
  assert.equal(lib.site('sfwb://history'), null);
  assert.equal(lib.site('not a url'), null);
  const allowed = ['example.com'];
  assert.equal(lib.adActive('https://example.com/', true, allowed), false);
  assert.equal(lib.adActive('https://video.example.com/', true, allowed), false);
  assert.equal(lib.adActive('https://notexample.com/', true, allowed), true);
  assert.equal(lib.adActive('https://other.org/', true, allowed), true);
  assert.equal(lib.adActive('https://other.org/', false, []), false);
  assert.equal(lib.adActive('sfwb://settings', true, allowed), true, 'non-web pages count as blocked');
  assert.equal(lib.allowedEntry('video.example.com', allowed), 'example.com');
});

test('password CSV: RFC 4180 quoting, header variants, BOM and CRLF', () => {
  const csv = '﻿name,URL,Username,Password,note\r\n' +
    'a,https://a.com/login,alice,"pa,ss ""quoted""",x\r\n' +
    'b,https://b.com,"bob\nsmith","multi\nline",\r\n' +
    'c,https://c.com,carol,,\r\n' +
    'short,row\r\n';
  assert.deepEqual(lib.parsePasswordCSV(csv), [
    { url: 'https://a.com/login', username: 'alice', password: 'pa,ss "quoted"' },
    { url: 'https://b.com', username: 'bob\nsmith', password: 'multi\nline' },
  ]);
  // Firefox's export and Bitwarden's column names.
  assert.deepEqual(lib.parsePasswordCSV('"url","username","password","httpRealm"\n"https://x.org","u","p",""'),
    [{ url: 'https://x.org', username: 'u', password: 'p' }]);
  assert.deepEqual(lib.parsePasswordCSV('folder,login_uri,login_username,login_password\n,https://y.org,me,pw\n'),
    [{ url: 'https://y.org', username: 'me', password: 'pw' }]);
  assert.deepEqual(lib.parsePasswordCSV('a,b,c\n1,2,3'), [], 'no recognised columns');
  assert.deepEqual(lib.parsePasswordCSV(''), []);
});

test('password CSV: what is written reads back the same', () => {
  const logins = [{ url: 'https://a.com/', username: 'x,y', password: 'q"uote\nnl' }, { url: 'https://b.com/', username: '', password: 'p' }];
  const out = lib.writePasswordCSV(logins);
  assert.ok(out.startsWith('name,url,username,password\n'));
  assert.deepEqual(lib.parsePasswordCSV(out), logins);
  assert.equal(lib.passwordHost('https://www.Example.com/login'), 'example.com');
});

test('panic keys need a real modifier or an F-key', () => {
  assert.ok(lib.panicKeyOK('Alt+Shift+Z'));
  assert.ok(lib.panicKeyOK('F9'));
  assert.ok(lib.panicKeyOK('Control+`'));
  assert.ok(!lib.panicKeyOK('Shift+A'));
  assert.ok(!lib.panicKeyOK('A'));
  assert.ok(lib.APP_SHORTCUTS.includes('Control+T') && lib.APP_SHORTCUTS.includes('F11'));
  for (const k of ['Control+Alt+Up', 'Control+Alt+Down', 'Control+Alt+T']) assert.ok(lib.APP_SHORTCUTS.includes(k), k + ' (opacity, keep on top)');
  for (const c of lib.PANIC_CANDIDATES) assert.ok(lib.panicKeyOK(c) && !lib.APP_SHORTCUTS.includes(c), c);
});

test('passwords are filed by scheme too: an https login is never offered on http', () => {
  assert.equal(lib.passwordScheme('https://example.com/login'), 'https');
  assert.equal(lib.passwordScheme('http://example.com/login'), 'http');
  assert.equal(lib.passwordScheme('example.com'), 'https', 'a bare host (CSV) counts as https');
  const old = { host: 'example.com', username: 'me' }, plain = { host: 'example.com', scheme: 'http', username: 'me' };
  assert.ok(lib.passwordFor(old, 'example.com', 'https'), 'entries saved before the scheme was kept count as https');
  assert.ok(!lib.passwordFor(old, 'example.com', 'http'));
  assert.ok(lib.passwordFor(plain, 'example.com', 'http') && !lib.passwordFor(plain, 'example.com', 'https'));
  assert.ok(!lib.passwordFor(old, 'other.com', 'https'));
});

test('site permissions: only fullscreen, clipboard writes and mailto: links', () => {
  for (const p of ['fullscreen', 'clipboard-sanitized-write']) assert.ok(lib.permissionAllowed(p), p);
  for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'midiSysex', 'pointerLock', 'keyboardLock',
    'display-capture', 'hid', 'serial', 'usb', 'idle-detection', 'window-management', 'storage-access', 'unknown']) assert.ok(!lib.permissionAllowed(p), p);
  assert.ok(lib.permissionAllowed('openExternal', { externalURL: 'mailto:someone@example.com' }));
  for (const u of ['zoommtg://zoom.us/join', 'ms-settings:privacy', 'file:///etc/passwd', 'javascript:alert(1)', '', undefined]) {
    assert.ok(!lib.permissionAllowed('openExternal', { externalURL: u }), String(u));
  }
  assert.ok(!lib.permissionAllowed('openExternal'));
});

test('the panic shortcut is recognised inside the browser when the system would not take it', () => {
  const k = (key, code, mods = {}) => ({ key, code, control: false, alt: false, shift: false, meta: false, ...mods });
  assert.ok(lib.inputMatches('Alt+Shift+Z', k('Z', 'KeyZ', { alt: true, shift: true })));
  assert.ok(lib.inputMatches('Alt+Shift+Z', k('Ω', 'KeyZ', { alt: true, shift: true })), 'by key position when Alt changes the letter');
  assert.ok(!lib.inputMatches('Alt+Shift+Z', k('Z', 'KeyZ', { alt: true })), 'every modifier must match');
  assert.ok(!lib.inputMatches('Alt+Shift+Z', k('Z', 'KeyZ', { alt: true, shift: true, control: true })), 'and no others');
  assert.ok(lib.inputMatches('Control+Escape', k('Escape', 'Escape', { control: true })));
  assert.ok(lib.inputMatches('Control+Alt+Space', k(' ', 'Space', { control: true, alt: true })));
  assert.ok(lib.inputMatches('Alt+`', k('`', 'Backquote', { alt: true })));
  assert.ok(lib.inputMatches('F9', k('F9', 'F9')));
  assert.ok(lib.inputMatches('Control+Alt+Up', k('ArrowUp', 'ArrowUp', { control: true, alt: true })));
  assert.ok(lib.inputMatches('Control+1', k('1', 'Digit1', { control: true })));
  assert.ok(!lib.inputMatches('Control+1', k('2', 'Digit2', { control: true })));
});

test('ad blocker: lists and scriptlet resources come from the installed package\'s commit, never from master', () => {
  const adblock = require('../adblock');
  const { gitHead, version } = require('@ghostery/adblocker/package.json');
  assert.equal(adblock.GHOSTERY_COMMIT, gitHead, `the pinned commit is @ghostery/adblocker ${version}'s: update GHOSTERY_COMMIT in adblock.js`);
  for (const u of adblock.LISTS) assert.ok(!u.includes('/master/'), u);
  const resources = 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/resources.json';
  assert.equal(adblock.pinned(resources), resources.replace('/master/', `/${gitHead}/`));
  assert.equal(adblock.pinned('https://easylist.to/easylist/easylist.txt'), 'https://easylist.to/easylist/easylist.txt');
});

test('mobile sites: YouTube\'s desktop mark leaves the address', () => {
  const f = lib.withoutDesktopMark;
  assert.equal(f('https://www.youtube.com/watch?app=desktop&v=abc'), 'https://www.youtube.com/watch?v=abc');
  assert.equal(f('https://www.youtube.com/?app=desktop'), 'https://www.youtube.com/');
  for (const u of ['https://www.youtube.com/watch?v=abc', 'https://notyoutube.com/?app=desktop', 'https://example.com/?app=1', 'about:blank', '']) assert.equal(f(u), u);
});
