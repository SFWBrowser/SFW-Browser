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

// Secure DNS choices, the same as the macOS version.
const DNS_CHOICES = [
  { id: 'system', name: 'System DNS (off)', url: '' },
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
const APP_SHORTCUTS = ('T Shift+T N W Shift+W L R Shift+R F Shift+F G Shift+G H J D Shift+O Tab Shift+Tab PageDown PageUp ' +
  '1 2 3 4 5 6 7 8 9 = - 0 , F5').split(' ').map(k => 'Control+' + k).concat(['Alt+Left', 'Alt+Right', 'F3', 'Shift+F3', 'F5', 'Shift+F5', 'F6', 'F11']);

/** A panic key must not be typed by accident: it needs a modifier other than Shift alone, or be an F-key. */
function panicKeyOK(accel) {
  const parts = accel.split('+');
  const key = parts.pop();
  return /^F\d{1,2}$/.test(key) || parts.some(m => m !== 'Shift');
}

module.exports = {
  bare, complete, urlFor, toURL, site, allowedEntry, adActive,
  csvRecords, parsePasswordCSV, writePasswordCSV, passwordHost, DNS_CHOICES, PANIC_CANDIDATES, APP_SHORTCUTS, panicKeyOK,
};
