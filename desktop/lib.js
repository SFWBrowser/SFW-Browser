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
const APP_SHORTCUTS = ('T Shift+T N W Shift+W L R Shift+R F Shift+F G Shift+G H J D Shift+O Shift+B Tab Shift+Tab PageDown PageUp ' +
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

module.exports = {
  bare, complete, urlFor, toURL, site, allowedEntry, adActive, isFolder, bmMigrate, bmFind, bmFolderPath, bmAdd, bmMove, bmRemove, bmRestore, bmLinks,
  csvRecords, parsePasswordCSV, writePasswordCSV, passwordHost, passwordScheme, passwordFor, permissionAllowed, DNS_CHOICES, PANIC_CANDIDATES,
  APP_SHORTCUTS, panicKeyOK, inputMatches,
  osLabel, emailOK, reportBody, githubIssueURL, reportError, MAX_ISSUE_URL,
};
