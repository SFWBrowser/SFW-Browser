// Pure helpers with no Electron dependency, so they can be tested with plain Node.

// Address bar completion, as in the macOS version: site names from bookmarks and history.

/** "https://www.example.com/a" -> "example.com/a" */
function bare(url) {
  return url.replace(/^https?:\/\//, '').replace(/^www\./, '');
}

/** The rest of what's being typed: a site name first, a full address when the typing has a "/". */
function complete(typed, candidates) {
  const t = typed.toLowerCase();
  if (!t || t.includes(' ')) return null;
  for (const u of candidates) {
    const b = bare(u);
    const target = t.includes('/') ? b : b.split('/')[0];
    if (target.toLowerCase().startsWith(t) && target.length > t.length) return target.slice(t.length);
  }
  return null;
}

/** The full address a completed text stands for, keeping http where the site uses it. */
function urlFor(text, candidates) {
  const t = text.toLowerCase();
  return candidates.find(u => { const b = bare(u).toLowerCase(); return b === t || b === t + '/'; }) || null;
}

/** What the address bar should load for the typed text: a known site, an address, or a Google search. */
function toURL(text, candidates) {
  const s = text.trim();
  if (!s) return null;
  if (s.includes('://') || /^(about|file|sfwb):/i.test(s)) return s;
  const known = urlFor(s, candidates);
  if (known) return known;
  if (s.includes('.') && !s.includes(' ')) return 'https://' + s;
  return 'https://www.google.com/search?q=' + encodeURIComponent(s);
}

// Ad blocker allow list.

/** The site an address belongs to, without "www.", or null for non-web pages. */
function site(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch { return null; }
}

/** The allow-list entry that covers a site (an allowed parent domain covers its subdomains). */
function allowedEntry(s, allowed) {
  return s ? allowed.find(a => s === a || s.endsWith('.' + a)) || null : null;
}

/** Whether ads are blocked on this page. */
function adActive(url, enabled, allowed) {
  return !!enabled && !allowedEntry(site(url), allowed);
}

// Password CSV (Chrome, Firefox, Edge, Safari and 1Password exports share the url/username/password columns).

/** RFC 4180: quoted fields may hold commas, quotes ("") and line breaks. */
function csvRecords(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  text = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}

function parsePasswordCSV(text) {
  const rows = csvRecords(text);
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim().toLowerCase());
  const col = names => names.map(n => header.indexOf(n)).find(i => i >= 0);
  const u = col(['url', 'website', 'login_uri', 'origin']);
  const n = col(['username', 'login', 'login_username', 'user']);
  const p = col(['password', 'login_password']);
  if (u === undefined || n === undefined || p === undefined) return [];
  return rows.slice(1)
    .filter(r => r.length > Math.max(u, n, p) && r[p] !== '')
    .map(r => ({ url: r[u], username: r[n], password: r[p] }));
}

function writePasswordCSV(logins) {
  const q = s => /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  const host = u => { try { return new URL(u).hostname; } catch { return u; } };
  return 'name,url,username,password\n' +
    logins.map(l => [host(l.url), l.url, l.username, l.password].map(q).join(',')).join('\n') + '\n';
}

/** "https://www.example.com/login" -> "example.com", the key saved passwords are filed under. */
function passwordHost(s) {
  let h;
  try { h = new URL(s).hostname; } catch { h = s; }
  return h.toLowerCase().replace(/^www\./, '');
}
/** Saved logins are kept per scheme as well as host, so an https login is never offered on http. Entries saved before
 *  the scheme was kept count as https. */
function passwordScheme(s) {
  try { return new URL(s).protocol === 'http:' ? 'http' : 'https'; } catch { return 'https'; }
}
const passwordFor = (entry, host, scheme) => entry.host === host && (entry.scheme || 'https') === scheme;

// Site permissions: no prompts; only fullscreen, writing to the clipboard, and mailto: links (to the mail app).
function permissionAllowed(permission, details = {}) {
  if (permission === 'openExternal') return /^mailto:/i.test(details.externalURL || '');
  return permission === 'fullscreen' || permission === 'clipboard-sanitized-write';
}

// Bookmarks: a tree whose root is the bookmarks bar. A folder has `children`, a link has `url`; order is array order.
// Version 1 was a flat list of { title, url, folder: "A/B", date }.

const isFolder = n => Array.isArray(n?.children);

/** Version 1 or 2 data -> a version 2 tree. Old items keep their order; an item without a folder goes on the bar
 *  itself, an item in "A/B" goes into folder B inside folder A on the bar (created in the order first seen). */
function bmMigrate(data) {
  if (data && !Array.isArray(data) && isFolder(data)) {
    data.id = 'bar';
    const all = [];
    const walk = n => { for (const c of n.children) { all.push(c); if (isFolder(c)) walk(c); } };
    walk(data);
    data.next = all.reduce((m, c) => Math.max(m, (parseInt(c.id, 10) || 0) + 1), data.next || 1);
    for (const c of all) if (!c.id) c.id = String(data.next++);
    return data;
  }
  const root = { id: 'bar', title: 'Bookmarks bar', children: [], next: 1 };
  for (const b of Array.isArray(data) ? data : []) {
    if (!b || typeof b.url !== 'string') continue;
    bmAdd(root, bmFolderPath(root, b.folder || '').id, { title: b.title || b.url, url: b.url, date: b.date });
  }
  return root;
}

/** The node with this id: { node, parent, index }, or null. */
function bmFind(root, id) {
  if (root.id === id) return { node: root, parent: null, index: -1 };
  const walk = n => {
    for (const [index, c] of n.children.entries()) {
      if (c.id === id) return { node: c, parent: n, index };
      const r = isFolder(c) && walk(c);
      if (r) return r;
    }
    return null;
  };
  return isFolder(root) ? walk(root) : null;
}

/** The folder at "A/B" under the bar, made if missing. */
function bmFolderPath(root, p) {
  let f = root;
  for (const name of String(p).split('/').filter(Boolean)) {
    f = f.children.find(c => isFolder(c) && c.title === name) || bmAdd(root, f.id, { title: name, children: [] });
  }
  return f;
}

/** Adds a link ({ title, url }) or a folder ({ title, children: [] }) to a folder, at index (default: the end). */
function bmAdd(root, parentId, item, index) {
  const p = bmFind(root, parentId)?.node;
  if (!isFolder(p)) return null;
  const node = isFolder(item) ? { id: String(root.next++), title: String(item.title || 'New folder'), children: [] }
    : { id: String(root.next++), title: String(item.title || item.url), url: String(item.url), date: item.date ?? Date.now(), ...(item.icon ? { icon: item.icon } : {}) };
  p.children.splice(Number.isInteger(index) ? Math.max(0, Math.min(index, p.children.length)) : p.children.length, 0, node);
  return node;
}

/** Moves a node into a folder before the child now at index (as a drop shows it, counting the node itself).
 *  A folder can't go into itself or its subfolders. */
function bmMove(root, id, parentId, index) {
  const src = bmFind(root, id), dst = bmFind(root, parentId);
  if (!src?.parent || !isFolder(dst?.node) || bmFind(src.node, parentId)) return false;
  const kids = dst.node.children;
  if (!Number.isInteger(index)) index = kids.length;
  if (kids === src.parent.children && index > src.index) index--;
  src.parent.children.splice(src.index, 1);
  kids.splice(Math.max(0, Math.min(index, kids.length)), 0, src.node);
  return true;
}

/** Removes a node; what it returns puts it back with bmRestore. */
function bmRemove(root, id) {
  const f = bmFind(root, id);
  if (!f?.parent) return null;
  f.parent.children.splice(f.index, 1);
  return { node: f.node, parentId: f.parent.id, index: f.index };
}
function bmRestore(root, removed) {
  const p = bmFind(root, removed.parentId)?.node || root;
  p.children.splice(Math.min(removed.index, p.children.length), 0, removed.node);
}

/** Every link, in the order the bar and its folders show them. */
function bmLinks(root) {
  const out = [];
  const walk = n => { for (const c of n.children) if (isFolder(c)) walk(c); else out.push(c); };
  walk(root);
  return out;
}

// Secure DNS choices, the same as the macOS version.
const DNS_CHOICES = [
  { id: 'system', name: "Off: your network's DNS", url: '' },
  { id: 'adguard', name: 'AdGuard DNS: blocks ads and trackers', url: 'https://dns.adguard-dns.com/dns-query', addresses: ['94.140.14.14'] },
  { id: 'mullvad', name: 'Mullvad DNS: blocks ads and trackers', url: 'https://adblock.dns.mullvad.net/dns-query', addresses: ['194.242.2.3'] },
  { id: 'cloudflare', name: 'Cloudflare 1.1.1.1', url: 'https://cloudflare-dns.com/dns-query', addresses: ['1.1.1.1'] },
  { id: 'cloudflare-security', name: 'Cloudflare 1.1.1.2: blocks malware', url: 'https://security.cloudflare-dns.com/dns-query', addresses: ['1.1.1.2'] },
  { id: 'google', name: 'Google 8.8.8.8', url: 'https://dns.google/dns-query', addresses: ['8.8.8.8'] },
  { id: 'quad9', name: 'Quad9 9.9.9.9: blocks malware', url: 'https://dns.quad9.net/dns-query', addresses: ['9.9.9.9'] },
];

// Panic shortcut suggestions, most convenient first, as Electron accelerators. The first free one is the default.
const PANIC_CANDIDATES = ['Alt+Shift+Z', 'Alt+Escape', 'Alt+`', 'Control+Escape', 'Control+`', 'Control+Alt+Space', 'Control+Alt+Shift+H'];

// The browser's own shortcuts, as accelerators: a panic key can't take one of these.
const APP_SHORTCUTS = ('T Shift+T N W Shift+W L R Shift+R F Shift+F G Shift+G H J D Shift+O Shift+B Shift+M Tab Shift+Tab PageDown PageUp ' +
  '1 2 3 4 5 6 7 8 9 = - 0 , F5 Alt+Up Alt+Down Alt+T').split(' ').map(k => 'Control+' + k).concat(['Alt+Left', 'Alt+Right', 'F3', 'Shift+F3', 'F5', 'Shift+F5', 'F6', 'F11']);

/** A panic key must not be typed by accident: it needs a modifier other than Shift alone, or be an F-key. */
function panicKeyOK(accel) {
  const parts = accel.split('+');
  const key = parts.pop();
  return /^F\d{1,2}$/.test(key) || parts.some(m => m !== 'Shift');
}

const ACCEL_KEYS = { Space: ' ', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight', Return: 'Enter', Esc: 'Escape' };
/** Whether a key press (Electron's before-input-event input) is this accelerator: the panic shortcut's fallback inside
 *  the browser when the system wouldn't register it. Letters and digits also match by key position (Alt changes them on some layouts). */
function inputMatches(accel, i) {
  const parts = String(accel).split('+'), key = parts.pop();
  const has = names => parts.some(p => names.includes(p));
  if (has(['Control', 'Ctrl', 'CommandOrControl', 'CmdOrCtrl']) !== !!i.control || has(['Alt', 'Option']) !== !!i.alt
    || has(['Shift']) !== !!i.shift || has(['Super', 'Meta', 'Command', 'Cmd']) !== !!i.meta) return false;
  const want = ACCEL_KEYS[key] || key;
  return i.key.toLowerCase() === want.toLowerCase() || (/^[A-Z0-9]$/i.test(key) && i.code === (/\d/.test(key) ? 'Digit' : 'Key') + key.toUpperCase());
}

// Report a Problem: the JSON for the report service, the GitHub issue form filled in, and why a send failed.

const ISSUES = 'https://github.com/SFWBrowser/SFW-Browser/issues/new';
const MAX_ISSUE_URL = 7000;

/** "Windows 11 (10.0.22631) x64", "Linux 6.8.0-45-generic x64", "macOS 15.2.0 arm64" */
function osLabel(platform, version, arch) {
  if (platform === 'win32') return `Windows ${Number(version.split('.')[2]) >= 22000 ? 11 : 10} (${version}) ${arch}`;
  return `${{ darwin: 'macOS', linux: 'Linux' }[platform] || platform} ${version} ${arch}`;
}

const emailOK = s => !s || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

/** "website" is the service's honeypot and stays empty. */
function reportBody({ message, email, version, os, page }) {
  return { message, ...(email ? { email } : {}), source: 'app', version, os, ...(page ? { page } : {}), website: '' };
}

/** A new issue on the problem form, filled in. The message is cut short (with "…") to keep the address under 7000 characters. */
function githubIssueURL(message, version, os) {
  const e = s => encodeURIComponent(s.toWellFormed());
  const title = [...message.split(/\s+/).filter(Boolean).join(' ')].slice(0, 60).join('');
  const make = m => `${ISSUES}?template=problem.yml&title=${e(title)}&what=${e(m)}&version=${e(version)}&os=${e(os)}&source=app`;
  let s = make(message), cut = [...message];
  while (s.length > MAX_ISSUE_URL && cut.length) {
    cut = cut.slice(0, -(Math.floor((s.length - MAX_ISSUE_URL) / 12) + 1));   // a character is at most 12 characters encoded
    s = make(cut.join('') + '…');
  }
  return s;
}

/** Why a report wasn't sent, in plain words. Status 0: no answer at all. */
function reportError(status, error, timedOut) {
  if (error === 'mail-not-configured') return "The report service isn't set up to deliver messages right now.";
  if (error === 'busy') return 'Reports are busy today: the report service has had all it can take for now.';
  if (error === 'rate-limited' || status === 429) return 'Too many reports came from your network in a short time. Try again later.';
  if (error === 'invalid' || status === 400) return "The report service didn't accept it. Check the email address, if you gave one.";
  if (!status) return timedOut ? "The report service didn't answer in time." : "The report service couldn't be reached. Check your internet connection.";
  return `The report service had a problem (error ${status}).`;
}

// MARK: plugins (../plugins/SPEC.md)

const PLUGIN_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PLUGIN_FILE = /^(?!.*\.\.)[\w.-]+(\/[\w.-]+)*$/;   // a relative path inside the plugin's folder
/** What plugins that aren't official may use (version 1). */
const PLUGIN_PERMISSIONS = ['storage', 'activeTab'];

/** A plugin.json read from folder `folder`, cleaned up; null when it can't be used. `official` says whether the host has
 *  native code for this id: only then does "official": true count, and only then may it have helpers and downloads. */
function pluginManifest(m, folder, official) {
  if (!m || typeof m !== 'object' || m.id !== folder || !PLUGIN_ID.test(folder) || typeof m.name !== 'string' || !m.name.trim()) return null;
  const isOfficial = m.official === true && !!official;
  const file = f => typeof f === 'string' && PLUGIN_FILE.test(f) ? f : null;
  const settings = (Array.isArray(m.settings) ? m.settings : []).filter(d => d && typeof d.key === 'string' && typeof d.label === 'string'
    && (d.type === 'boolean' || (d.type === 'number' && Number.isFinite(d.default))));
  const permissions = (Array.isArray(m.permissions) ? m.permissions : []).filter(p => typeof p === 'string' && (isOfficial || PLUGIN_PERMISSIONS.includes(p)));
  return {
    id: m.id, name: m.name.trim(), version: String(m.version || ''), description: String(m.description || ''), author: String(m.author || ''),
    official: isOfficial, defaultEnabled: m.defaultEnabled === true, icon: file(m.icon), popup: file(m.popup), permissions, settings,
    popupSize: [0, 1].map(i => Number.isFinite(m.popupSize?.[i]) ? Math.min(800, Math.max(120, m.popupSize[i])) : [320, 380][i]),
    helpers: isOfficial && m.helpers && typeof m.helpers === 'object' ? m.helpers : {},
  };
}

/** A setting's value: the saved one when it fits its definition, else the default; numbers kept within min and max. */
function pluginSettingValue(d, v) {
  if (d.type === 'boolean') return typeof v === 'boolean' ? v : d.default === true;
  const n = typeof v === 'number' && Number.isFinite(v) ? v : d.default;
  return Math.min(d.max ?? Infinity, Math.max(d.min ?? -Infinity, n));
}
/** A plugin's settings, from what plugins.json saved for it. */
const pluginSettings = (m, saved) => Object.fromEntries(m.settings.map(d => [d.key, pluginSettingValue(d, saved?.[d.key])]));
/** Whether a plugin is on: as saved, else its default. */
const pluginEnabled = (m, entry) => typeof entry?.enabled === 'boolean' ? entry.enabled : m.defaultEnabled;

/** The route a helper's traffic takes, the same as the pages': with the VPN on and up, through its local HTTP proxy;
 *  on but not up, held (no transfers until it is); off, direct. `tor`: the VPN is Tor (torrents never run over it). */
function helperRoute(vpnOff, httpPort, mode) {
  if (vpnOff) return { hold: false, proxy: null, tor: false };
  return { hold: !httpPort, proxy: httpPort ? `http://127.0.0.1:${httpPort}` : null, tor: mode === 'tor' };
}

// MARK: updates (updates.js; ../updates.swift has the same)

const crypto = require('node:crypto');
const UPDATE_KEY = 'SsMEjR5NSJhSq9crQEQlZ0LI3TcRw6jvMFWgbEyzNKg=';
/** The manifest in an update.json, { version, files: { win: { name, size, sha256 }, … } }, if `key` signed it; else null. */
function updateManifest(text, key) {
  try {
    if (text.length > 65536) return null;
    const { signed, signature } = JSON.parse(text);
    const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')]), format: 'der', type: 'spki' });
    if (!crypto.verify(null, Buffer.from(signed), pub, Buffer.from(signature, 'base64'))) return null;
    const m = JSON.parse(signed);
    const ok = /^\d+\.\d+\.\d+$/.test(m.version) && Object.values(m.files).every(f => /^[A-Za-z0-9][\w.-]*$/.test(f.name) && f.size > 0 && /^[0-9a-f]{64}$/.test(f.sha256));
    return ok ? m : null;
  } catch { return null; }
}
/** Whether version a is newer than b. A test build (0.6.1-test) comes before its release. */
function newerVersion(a, b) {
  const parts = v => [...[0, 1, 2].map(i => Number(String(v).split('-')[0].split('.')[i]) || 0), String(v).includes('-') ? 0 : 1];
  const x = parts(a), y = parts(b), i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/** aria2c's command line for Fast Downloads: JSON-RPC on 127.0.0.1 only, with a secret; every download added paused
 *  (the host starts the ones that should run); torrents only when allowed. */
function aria2Args({ port, secret, dir, session, resume, split, proxy, torrents, pid, caBundle }) {
  const a = ['--enable-rpc=true', '--rpc-listen-all=false', `--rpc-listen-port=${port}`, `--rpc-secret=${secret}`,
    `--dir=${dir}`, '--continue=true', `--split=${split}`, `--max-connection-per-server=${Math.min(16, split)}`, '--min-split-size=1M',
    '--file-allocation=none', '--auto-file-renaming=false', '--allow-overwrite=false', '--pause=true',
    `--save-session=${session}`, '--save-session-interval=1', '--quiet=true', '--seed-time=0', `--stop-with-process=${pid}`,
    `--follow-torrent=${!!torrents}`, `--enable-dht=${!!torrents}`, `--enable-dht6=${!!torrents}`, `--enable-peer-exchange=${!!torrents}`,
    '--bt-enable-lpd=false'];
  if (resume) a.push(`--input-file=${session}`);
  if (proxy) a.push(`--all-proxy=${proxy}`, '--proxy-method=tunnel');
  if (caBundle) a.push(`--ca-certificate=${caBundle}`);
  return a;
}

/** aria2 writes its global options into every download in the session file. Those that depend on the moment (the
 *  VPN's proxy, whose port changes each time it connects; retries; torrents) are taken out before it's loaded again, so
 *  restored downloads get the current ones. */
const ARIA2_SESSION_DROP = new Set(['all-proxy', 'all-proxy-user', 'all-proxy-passwd', 'http-proxy', 'https-proxy', 'ftp-proxy', 'no-proxy',
  'proxy-method', 'max-tries', 'retry-wait', 'follow-torrent']);
const aria2Session = text => text.split('\n').filter(l => !(/^\s/.test(l) && ARIA2_SESSION_DROP.has(l.trim().split('=')[0]))).join('\n');

/** aria2's tellStatus answer -> what the Downloads page and the plugin's popup show. */
function aria2Item(s) {
  const state = { active: 'active', waiting: 'waiting', paused: 'paused', complete: 'complete', error: 'error' }[s.status] || 'removed';
  return { state, done: Number(s.completedLength) || 0, total: Number(s.totalLength) || 0, speed: state === 'active' ? Number(s.downloadSpeed) || 0 : 0,
    error: state === 'error' ? s.errorMessage || `Error ${s.errorCode}` : '' };
}

// MARK: Video Downloader (../plugins/video-downloader)

/** Its helpers, yt-dlp and ffmpeg: never bundled. Turned on, the plugin downloads them from the GitHub release that
 *  ../scripts/video-helpers.sh makes, checks each archive against the size and SHA-256 here (never against anything
 *  fetched) and unpacks them into userData/helpers/video/<version>/. videodownloader.swift has the same table for macOS
 *  (test/plugins.test.js compares them). Platforms: mac (universal), win-x64, linux-x64 (see videoPlatform). */
const VIDEO_HELPERS = {
  version: '2026.12.12-9.1',
  base: 'https://github.com/SFWBrowser/SFW-Browser/releases/download/helpers-video-1/',
  platforms: {
    mac: {
      'yt-dlp': { file: 'yt-dlp-2026.12.12-mac.tar.gz', size: 54685436, sha256: 'cd7c4b2712051edd220fb3ee08f01c3dca0782f0830d5e725e458f28fc5c5ef1', exe: 'yt-dlp/yt-dlp_macos' },
      ffmpeg: { file: 'ffmpeg-9.1-mac-universal.tar.gz', size: 21740854, sha256: 'dd957c665d9135f1062e2c9b94b7f982490ceb8ba6b44c758d365ecd6dba9c93', exe: 'ffmpeg' },
    },
    'win-x64': {
      'yt-dlp': { file: 'yt-dlp-2026.12.12-win-x64.tar.gz', size: 23391885, sha256: 'b598562b8fb6ae4961d5a4e1b25879bb32aea26491f0414c24b61c5ede3a1c52', exe: 'yt-dlp/yt-dlp.exe' },
      ffmpeg: { file: 'ffmpeg-9.1-win-x64.tar.gz', size: 58054626, sha256: '17d941f569689221e75a7544d38eaf1ecb9905398c818c170bb83c185ef77b85', exe: 'ffmpeg.exe' },
    },
    'linux-x64': {
      'yt-dlp': { file: 'yt-dlp-2026.12.12-linux-x64.tar.gz', size: 41522343, sha256: 'f2f0efb29d5b6785cf81ed791f581b4ac76bdac2358f88ba1f223bf680e542da', exe: 'yt-dlp/yt-dlp_linux' },
      ffmpeg: { file: 'ffmpeg-9.1-linux-x64.tar.gz', size: 61744838, sha256: 'd77d639acca961db4086395999ccbb600fe995dff7fd3ab102aaec4a3f1c417d', exe: 'ffmpeg' },
    },
  },
};
/** The key of VIDEO_HELPERS.platforms for a computer (process.platform, process.arch); macOS's builds are universal. */
const videoPlatform = (platform, arch) => platform === 'darwin' ? 'mac' : `${platform === 'win32' ? 'win' : platform}-${arch}`;

/** Sites whose videos are all protected (DRM): the button says so without asking yt-dlp. */
const DRM_SITES = ['netflix.com', 'disneyplus.com', 'primevideo.com', 'hulu.com', 'max.com', 'hbomax.com', 'tv.apple.com', 'peacocktv.com',
  'paramountplus.com', 'crunchyroll.com', 'blutv.com', 'exxen.com', 'gain.tv', 'tod.tv'];
function drmSite(url) {
  try { const h = new URL(url).hostname.toLowerCase(); return DRM_SITES.some(s => h === s || h.endsWith('.' + s)); } catch { return false; }
}
/** The menu for what yt-dlp -J found: the best, each height when there are several, audio only when offered apart.
 *  Formats marked as protected don't count. null: nothing that can be saved. */
function videoOptions(info) {
  const formats = (Array.isArray(info?.formats) ? info.formats : info?.url ? [info] : []).filter(f => f && f.has_drm !== true && f.ext !== 'unknown_video'); // unknown_video: not media (often a refusal page)
  const video = formats.filter(f => f.vcodec !== 'none');
  const heights = [...new Set(video.map(f => f.height).filter(h => Number.isInteger(h) && h > 0))].sort((a, b) => b - a);
  const out = video.length ? [{ key: 'best', label: heights.length ? `Best (${heights[0]}p)` : 'Best quality' }] : [];
  if (heights.length > 1) out.push(...heights.map(h => ({ key: String(h), label: `${h}p` })));
  if (formats.some(f => f.vcodec === 'none' && f.acodec && f.acodec !== 'none')) out.push({ key: 'audio', label: 'Audio only' });
  return out.length ? out : null;
}
const isStream = info => !!info?.formats?.some(f => /^m3u8|dash/.test(f?.protocol || ''));
/** A page's title as a file name for any system, without the extension; '' when nothing is left of it. */
function videoFileName(title) {
  let s = String(title || '').replace(/[/\\:*?"<>|\p{Cc}\s]+/gu, ' ').trim();
  while (Buffer.byteLength(s) > 120) s = [...s].slice(0, -1).join('');
  return s.replace(/^[. ]+|[. ]+$/g, '');
}
/** yt-dlp's format choice for a menu entry. */
const videoFormat = key => key === 'audio' ? 'ba' : /^\d+$/.test(key) ? `bv*[height<=${key}]+ba/b[height<=${key}]` : 'bv*+ba/b';
const YTDLP_PROGRESS = 'download:SFWB %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s';
/** yt-dlp's command line: no config, plugins or playlists of the user's; always an explicit proxy (an empty one means
 *  direct, so no proxy from the environment is used); HLS by yt-dlp itself, through that proxy. With `dir`, a download
 *  into that folder (four parts of a stream at a time) with progress lines (ytdlpProgress), else -J (the video's details). */
function ytdlpArgs({ url, ffmpeg, cache, proxy, cookies, userAgent, referer, key, dir }) {
  const a = ['--ignore-config', '--no-plugin-dirs', '--no-playlist', '--color', 'never', '--ffmpeg-location', ffmpeg, '--cache-dir', cache,
    '--downloader', 'm3u8:native', '--proxy', proxy || ''];
  if (userAgent) a.push('--user-agent', userAgent);
  // The video's own address: asked for as a player does. yt-dlp's default Accept is a page visit's (text/html), and some
  // sites answer that with a short refusal instead of the video.
  if (referer) a.push('--referer', referer, '--add-headers', 'Accept:*/*');
  if (cookies) a.push('--cookies', cookies);
  if (dir) a.push('-N', '4', '-f', videoFormat(key), '-S', 'res,ext:mp4:m4a', '--merge-output-format', 'mp4', '--write-thumbnail', '--newline', '--progress',
    '--progress-template', YTDLP_PROGRESS, '-P', dir, '-o', '%(title).120B.%(ext)s');
  else a.push('-J');
  return [...a, '--', url];
}
/** A progress line of ytdlpArgs: bytes done, total (or yt-dlp's estimate; 0 while unknown), speed. */
function ytdlpProgress(line) {
  const m = /^SFWB (\S+) (\S+) (\S+) (\S+)/.exec(line);
  if (!m) return null;
  const n = s => Number.isFinite(Number(s)) ? Math.round(Number(s)) : 0;
  return { done: n(m[1]), total: n(m[2]) || n(m[3]), speed: n(m[4]) };
}
/** Cookies in the Netscape format yt-dlp reads (--cookies). */
const netscapeCookies = cookies => '# Netscape HTTP Cookie File\n' + cookies
  .filter(c => ![c.domain, c.path, c.name, c.value].some(v => /[\t\r\n]/.test(String(v ?? ''))))
  .map(c => [c.domain, String(c.domain).startsWith('.') ? 'TRUE' : 'FALSE', c.path || '/', c.secure ? 'TRUE' : 'FALSE',
    Math.round(c.expirationDate || 0), c.name, c.value].join('\t') + '\n').join('');
const htmlEscape = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** sfwb://offline/<id>: a saved video, played from the disk with nothing else on the page. */
const offlinePage = (title, id) => `<!doctype html><html><head><meta charset="utf-8"><title>${htmlEscape(title)}</title><style>
html, body { margin: 0; height: 100%; background: #000; } video { display: block; width: 100%; height: 100%; }
</style></head><body><video src="/${encodeURIComponent(id)}/video" controls autoplay></video></body></html>`;
const OFFLINE_CSP = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'";
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.m4a': 'audio/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mov': 'video/quicktime' };
/** A Range header against a file of `size` bytes: [start, end] inclusive, or null for the whole file. */
function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2]) || !size) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end ? [start, end] : null;
}

/** YouTube sends a computer from m.youtube.com to www with app=desktop in the address, and that keeps the desktop site for a
 *  phone too. */
function withoutDesktopMark(url) {
  let u; try { u = new URL(url); } catch { return url; }
  if (!/(^|\.)youtube\.com$/.test(u.hostname) || !u.searchParams.has('app')) return url;
  u.searchParams.delete('app');
  return u.href;
}

module.exports = {
  withoutDesktopMark, bare, complete, urlFor, toURL, site, allowedEntry, adActive, isFolder, bmMigrate, bmFind, bmFolderPath, bmAdd, bmMove, bmRemove, bmRestore, bmLinks,
  csvRecords, parsePasswordCSV, writePasswordCSV, passwordHost, passwordScheme, passwordFor, permissionAllowed, DNS_CHOICES, PANIC_CANDIDATES,
  APP_SHORTCUTS, panicKeyOK, inputMatches,
  osLabel, emailOK, reportBody, githubIssueURL, reportError, MAX_ISSUE_URL,
  PLUGIN_PERMISSIONS, pluginManifest, pluginSettingValue, pluginSettings, pluginEnabled, helperRoute, aria2Args, aria2Item, aria2Session,
  UPDATE_KEY, updateManifest, newerVersion, VIDEO_HELPERS, videoPlatform, DRM_SITES, drmSite, videoOptions, isStream, videoFileName, videoFormat, ytdlpArgs, ytdlpProgress, netscapeCookies, offlinePage, OFFLINE_CSP, VIDEO_TYPES, byteRange,
};
