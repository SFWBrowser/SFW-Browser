// Reads bookmarks, history, cookies and passwords from other browsers installed on this computer.
// Pure reading: nothing here touches SFW Browser's own stores (main.js does that).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

// Where each browser keeps its "User Data" folder. win: [base, dir] with base LOCALAPPDATA or APPDATA; linux: under ~/.config.
// keyring: the application name its key is saved under in the Linux keyring (libsecret).
const CHROMIUM = [
  { name: 'Chrome', win: ['LOCALAPPDATA', 'Google/Chrome/User Data'], linux: 'google-chrome', keyring: 'chrome' },
  { name: 'Edge', win: ['LOCALAPPDATA', 'Microsoft/Edge/User Data'], linux: 'microsoft-edge', keyring: 'microsoft-edge' },
  { name: 'Brave', win: ['LOCALAPPDATA', 'BraveSoftware/Brave-Browser/User Data'], linux: 'BraveSoftware/Brave-Browser', keyring: 'brave' },
  { name: 'Opera', win: ['APPDATA', 'Opera Software/Opera Stable'], linux: 'opera', keyring: 'opera' },
  { name: 'Opera GX', win: ['APPDATA', 'Opera Software/Opera GX Stable'], linux: null },
  { name: 'Vivaldi', win: ['LOCALAPPDATA', 'Vivaldi/User Data'], linux: 'vivaldi', keyring: 'vivaldi' },
  { name: 'Chromium', win: ['LOCALAPPDATA', 'Chromium/User Data'], linux: 'chromium', keyring: 'chromium' },
];
// Firefox and its forks: win under APPDATA, linux under the home folder. Each has a profiles.ini.
const FIREFOX = [
  { name: 'Firefox', win: 'Mozilla/Firefox', linux: '.mozilla/firefox', snap: 'firefox', flatpak: 'org.mozilla.firefox' },
  { name: 'Zen', win: 'zen', linux: '.zen' },
  { name: 'LibreWolf', win: 'librewolf', linux: '.librewolf' },
  { name: 'Waterfox', win: 'Waterfox', linux: '.waterfox' },
  { name: 'Floorp', win: 'Floorp', linux: '.floorp' },
];
const KINDS = ['bookmarks', 'history', 'cookies', 'passwords'];

const exists = p => fs.existsSync(p);
// Windows tools by full path: a bare name would also be looked for in the current folder first.
const winTool = (...p) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p);
const readJSON = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const byDir = (a, b) => a.dir.localeCompare(b.dir, undefined, { numeric: true });

/** Every browser profile found, as { browser, name, engine, profile, root, keyring }. */
function discover({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const out = [];
  for (const b of CHROMIUM) {
    const root = platform === 'win32' ? env[b.win[0]] && path.join(env[b.win[0]], b.win[1])
      : b.linux && [path.join(home, '.config', b.linux), path.join(home, 'snap', b.linux, 'common', b.linux)].find(exists);
    if (!root || !exists(root)) continue;
    // Profile folders and their names come from "Local State"; Opera keeps its only profile in the root.
    const cache = readJSON(path.join(root, 'Local State'))?.profile?.info_cache || {};
    let profiles = Object.entries(cache).map(([dir, info]) => ({ dir, name: info?.name || dir }));
    if (!cache.Default) profiles.push({ dir: 'Default', name: '' });
    profiles.push({ dir: '', name: '' });
    profiles = profiles.filter(p => ['History', 'Bookmarks'].some(f => exists(path.join(root, p.dir, f)))).sort(byDir);
    for (const p of profiles) {
      out.push({ browser: b.name, name: profiles.length > 1 && p.name ? `${b.name}: ${p.name}` : b.name,
        engine: 'chromium', profile: path.join(root, p.dir), root, keyring: b.keyring });
    }
  }
  for (const b of FIREFOX) {
    // Linux: also Ubuntu's snap Firefox and the Flatpak one.
    const root = platform === 'win32' ? env.APPDATA && path.join(env.APPDATA, b.win)
      : [path.join(home, b.linux), b.snap && path.join(home, 'snap', b.snap, 'common', b.linux), b.flatpak && path.join(home, '.var', 'app', b.flatpak, b.linux)]
        .filter(Boolean).find(exists);
    if (!root || !exists(root)) continue;
    const profiles = firefoxProfiles(root).filter(p => exists(path.join(p.dir, 'places.sqlite'))).sort(byDir);
    for (const p of profiles) {
      out.push({ browser: b.name, name: profiles.length > 1 ? `${b.name}: ${p.name}` : b.name,
        engine: 'firefox', profile: p.dir, root });
    }
  }
  return out;
}

/** Profiles listed in profiles.ini, plus any folder under Profiles/ that it doesn't mention. */
function firefoxProfiles(root) {
  const found = new Map();
  let ini = '';
  try { ini = fs.readFileSync(path.join(root, 'profiles.ini'), 'utf8'); } catch {}
  for (const section of ini.split(/^\[/m).filter(s => /^Profile\d+\]/.test(s))) {
    const get = k => (section.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim();
    const p = get('Path');
    if (!p) continue;
    const dir = get('IsRelative') === '0' ? p : path.join(root, p);
    found.set(path.resolve(dir), get('Name') || path.basename(dir));
  }
  const sub = path.join(root, 'Profiles');
  for (const d of exists(sub) ? fs.readdirSync(sub) : []) {
    const dir = path.resolve(sub, d);
    if (!found.has(dir)) found.set(dir, d.split('.').slice(1).join('.') || d);
  }
  return [...found].map(([dir, name]) => ({ dir, name }));
}

/** The system's default browser, by name as in the lists above, or null. */
function defaultBrowser(platform = process.platform) {
  let id = '';
  try {
    if (platform === 'win32') {
      id = execFileSync(winTool('reg.exe'), ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId'],
        { encoding: 'utf8', windowsHide: true });
    } else if (platform === 'linux') {
      id = execFileSync('xdg-settings', ['get', 'default-web-browser'], { encoding: 'utf8' });
    }
  } catch { return null; }
  return browserFromId(id);
}

/** "ChromeHTML", "MSEdgeHTM", "firefox.desktop", "Opera GXStable"… -> a browser name. */
function browserFromId(id) {
  const s = id.toLowerCase().replace(/[\s-]/g, '');
  const names = [['operagx', 'Opera GX'], ['opera', 'Opera'], ['chromium', 'Chromium'], ['chrome', 'Chrome'], ['msedge', 'Edge'],
    ['edge', 'Edge'], ['brave', 'Brave'], ['vivaldi', 'Vivaldi'], ['librewolf', 'LibreWolf'], ['waterfox', 'Waterfox'],
    ['floorp', 'Floorp'], ['zen', 'Zen'], ['firefox', 'Firefox']];
  return (names.find(([k]) => s.includes(k)) || [])[1] || null;
}

/** Why a kind can't be read from this source, or null when it can. */
function unsupported(source, kind) {
  if (source.engine === 'firefox' && kind === 'passwords') {
    return `Export them from ${source.browser} (Passwords, then ⋯, then Export Passwords) and import the CSV file.`;
  }
  return null;
}

// SQLite

/** Runs a query on a copy of the database (and its -wal), so a browser that's open doesn't get in the way. */
function query(file, sql, browser) {
  if (!exists(file)) throw new Error(`${path.basename(file)} not found`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-import-'));
  try {
    const copy = path.join(dir, 'db');
    try {
      fs.copyFileSync(file, copy);
      for (const ext of ['-wal', '-shm']) if (exists(file + ext)) fs.copyFileSync(file + ext, copy + ext);
    } catch (e) {
      if (e.code === 'EBUSY' || e.code === 'EPERM') throw new Error(`${path.basename(file)} is in use. Close ${browser} and try again.`);
      throw e;
    }
    const db = new DatabaseSync(copy);
    try { return db.prepare(sql).all(); } finally { db.close(); }
  } finally {
    // Windows: an antivirus may still be scanning the copy; a leftover temporary file must not fail the read.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  }
}

// Chromium encryption

/** Windows: the AES key in "Local State", itself protected with DPAPI for the signed-in user. */
function dpapiUnprotect(buf) {
  const ps = 'Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect(' +
    `[Convert]::FromBase64String('${buf.toString('base64')}'), $null, 'CurrentUser'))`;
  const out = execFileSync(winTool('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true });
  return Buffer.from(out.trim(), 'base64');
}

/** The keys for this browser's cookies and passwords: { gcm } on Windows, { v10, v11 } on Linux. */
function chromiumKeys(source, platform = process.platform) {
  if (platform === 'win32') {
    const enc = readJSON(path.join(source.root, 'Local State'))?.os_crypt?.encrypted_key;
    if (!enc) throw new Error('the encryption key was not found in Local State');
    const blob = Buffer.from(enc, 'base64');
    if (blob.subarray(0, 5).toString() !== 'DPAPI') throw new Error('the encryption key has an unknown format');
    return { gcm: dpapiUnprotect(blob.subarray(5)) };
  }
  if (platform === 'linux') {
    const derive = pw => crypto.pbkdf2Sync(pw, 'saltysalt', 1, 16, 'sha1');
    const keys = { v10: derive('peanuts') };
    try {
      const pw = execFileSync('secret-tool', ['lookup', 'application', source.keyring], { encoding: 'utf8' }).trim();
      if (pw) keys.v11 = derive(pw);
    } catch {}
    return keys;
  }
  throw new Error('reading saved sign-ins is supported on Windows and Linux only');
}

/**
 * Decrypts one Chromium value. Returns a Buffer, { appBound: true } for "v20" values (Chrome's app-bound encryption,
 * readable only by Chrome itself), or null when it can't be decrypted.
 */
function decryptValue(blob, keys) {
  blob = Buffer.from(blob);
  const tag = blob.subarray(0, 3).toString('latin1');
  if (tag === 'v20') return { appBound: true };
  if (tag !== 'v10' && tag !== 'v11') return null;
  try {
    if (keys.gcm) {
      // AES-256-GCM: 12-byte nonce, ciphertext, 16-byte tag.
      const d = crypto.createDecipheriv('aes-256-gcm', keys.gcm, blob.subarray(3, 15));
      d.setAuthTag(blob.subarray(blob.length - 16));
      return Buffer.concat([d.update(blob.subarray(15, blob.length - 16)), d.final()]);
    }
    const key = keys[tag];
    if (!key) return null;
    // Linux: AES-128-CBC with an IV of 16 spaces.
    const d = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([d.update(blob.subarray(3)), d.final()]);
  } catch { return null; }
}

/** A cookie in the shape Electron's session.cookies.set takes. sameSite: -1 unspecified, 0 None, 1 Lax, 2 Strict. */
function makeCookie({ host, name, value, path: p, expires, secure, httpOnly, sameSite }) {
  if (!host || !name) return null;
  p = p || '/';
  const c = { url: `http${secure ? 's' : ''}://${host.replace(/^\./, '')}${p}`, name, value, path: p, secure: !!secure, httpOnly: !!httpOnly };
  if (host.startsWith('.')) c.domain = host;
  if (expires) c.expirationDate = expires;
  c.sameSite = ({ 0: secure ? 'no_restriction' : 'unspecified', 1: 'lax', 2: 'strict' })[sameSite] || 'unspecified';
  return c;
}

// Readers. Dates are milliseconds since 1970.

const CHROME_EPOCH = 11644473600;   // seconds from 1601 to 1970

function chromiumBookmarks(s) {
  const roots = readJSON(path.join(s.profile, 'Bookmarks'))?.roots;
  if (!roots) throw new Error('Bookmarks not found');
  const out = [];
  const walk = (node, folder) => {
    if (node.type === 'url' && node.url) out.push({ title: node.name || node.url, url: node.url, folder });
    for (const c of node.children || []) walk(c, folder ? `${folder}/${node.name}` : node.name || '');
  };
  // The root folders themselves ("Bookmarks bar", "Other bookmarks") name the top level.
  for (const k of ['bookmark_bar', 'other', 'synced']) if (roots[k]) for (const c of roots[k].children || []) walk(c, roots[k].name || '');
  return out;
}

function chromiumHistory(s) {
  return query(path.join(s.profile, 'History'),
    `SELECT url, title, last_visit_time / 1000000 - ${CHROME_EPOCH} AS t FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT 5000`, s.browser)
    .map(r => ({ url: r.url, title: r.title || '', date: Number(r.t) * 1000 }));
}

function chromiumCookies(s, keys, counts) {
  const db = [path.join(s.profile, 'Network', 'Cookies'), path.join(s.profile, 'Cookies')].find(exists);
  if (!db) return [];
  // From database version 24 the plaintext starts with the SHA-256 of the cookie's domain.
  const version = Number(query(db, "SELECT value FROM meta WHERE key = 'version'", s.browser)[0]?.value || 0);
  const now = Date.now() / 1000;
  const out = [];
  for (const r of query(db, `SELECT host_key, name, value, encrypted_value, path, is_secure, is_httponly, samesite,
      CASE WHEN expires_utc = 0 THEN 0 ELSE expires_utc / 1000000 - ${CHROME_EPOCH} END AS expires FROM cookies`, s.browser)) {
    let value = r.value;
    if (r.encrypted_value && r.encrypted_value.length) {
      const plain = decryptValue(r.encrypted_value, keys);
      if (!plain) { counts.unreadable++; continue; }
      if (plain.appBound) { counts.appBound++; continue; }
      value = (version >= 24 && plain.length >= 32 ? plain.subarray(32) : plain).toString('utf8');
    }
    const expires = Number(r.expires);
    if (expires && expires < now) continue;
    const c = makeCookie({ host: r.host_key, name: r.name, value, path: r.path, expires,
      secure: r.is_secure, httpOnly: r.is_httponly, sameSite: Number(r.samesite) });
    if (c) out.push(c);
  }
  return out;
}

function chromiumLogins(s, keys, counts) {
  const out = [];
  for (const r of query(path.join(s.profile, 'Login Data'),
    'SELECT origin_url, username_value, password_value FROM logins WHERE blacklisted_by_user = 0', s.browser)) {
    const plain = decryptValue(r.password_value, keys);
    if (!plain) { counts.unreadable++; continue; }
    if (plain.appBound) { counts.appBound++; continue; }
    const password = plain.toString('utf8');
    if (password) out.push({ url: r.origin_url, username: r.username_value || '', password });
  }
  return out;
}

function firefoxHistory(s) {
  return query(path.join(s.profile, 'places.sqlite'),
    "SELECT url, IFNULL(title, '') AS title, last_visit_date / 1000 AS t FROM moz_places WHERE last_visit_date IS NOT NULL AND hidden = 0 ORDER BY last_visit_date DESC LIMIT 5000", s.browser)
    .map(r => ({ url: r.url, title: r.title, date: Number(r.t) }));
}

function firefoxBookmarks(s) {
  return query(path.join(s.profile, 'places.sqlite'), `
    SELECT IFNULL(b.title, '') AS title, p.url AS url, IFNULL(f.title, '') AS folder FROM moz_bookmarks b JOIN moz_places p ON b.fk = p.id
    LEFT JOIN moz_bookmarks f ON b.parent = f.id WHERE b.type = 1 AND p.url LIKE 'http%' ORDER BY b.id`, s.browser)
    .map(r => ({ title: r.title || r.url, url: r.url, folder: r.folder }));
}

function firefoxCookies(s) {
  const now = Date.now() / 1000;
  const out = [];
  for (const r of query(path.join(s.profile, 'cookies.sqlite'),
    'SELECT host, name, value, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies', s.browser)) {
    let e = Number(r.expiry);
    if (e > 1e11) e /= 1000;   // newer Firefox stores milliseconds
    if (e < now) continue;
    const c = makeCookie({ host: r.host, name: r.name, value: r.value, path: r.path, expires: e,
      secure: r.isSecure, httpOnly: r.isHttpOnly, sameSite: Number(r.sameSite) });
    if (c) out.push(c);
  }
  return out;
}

/**
 * Reads the chosen kinds from a source. `keys` replaces the system key lookup (for tests).
 * `progress(text, share)` gets a line to show and the share done, 0 to 1.
 */
async function read(source, kinds, { keys, progress = () => {} } = {}) {
  const r = { bookmarks: [], history: [], cookies: [], logins: [], problems: [], appBound: 0, unreadable: 0 };
  const wanted = KINDS.filter(k => kinds.includes(k) && !unsupported(source, k));
  let done = 0;
  const step = async (what, body) => {
    progress(`Reading ${what} from ${source.name}…`, done / wanted.length);
    await new Promise(res => setImmediate(res));   // let the progress message out before the synchronous work
    try { body(); } catch (e) { r.problems.push(`${what}: ${e.message}`); }
    done++;
  };
  const chromium = source.engine === 'chromium';
  if (wanted.includes('bookmarks')) await step('bookmarks', () => { r.bookmarks = chromium ? chromiumBookmarks(source) : firefoxBookmarks(source); });
  if (wanted.includes('history')) await step('history', () => { r.history = chromium ? chromiumHistory(source) : firefoxHistory(source); });
  let k = keys;
  const needKeys = chromium && (wanted.includes('cookies') || wanted.includes('passwords'));
  if (needKeys && !k) { try { k = chromiumKeys(source); } catch (e) { r.problems.push(`cookies and passwords: ${e.message}`); } }
  if (wanted.includes('cookies') && (!chromium || k)) await step('cookies', () => { r.cookies = chromium ? chromiumCookies(source, k, r) : firefoxCookies(source); });
  if (wanted.includes('passwords') && k) await step('passwords', () => { r.logins = chromiumLogins(source, k, r); });
  progress(`Read from ${source.name}`, 1);
  return r;
}

module.exports = { discover, firefoxProfiles, defaultBrowser, browserFromId, unsupported, decryptValue, makeCookie, read, query, KINDS };
