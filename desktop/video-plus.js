// Video+ player, the host side of the official plugin (../plugins/video-plus). Its page.js runs in every website frame and
// says which video or audio the person uses; here that becomes the one the floating buttons and the panel work on. Also
// kept here: the preferences, where videos were left (watched.json, by a hash of the address), a speed for each tab, and
// the floating buttons, each a small window of its own.
const { screen, webContents: allWebContents } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BUTTONS = ['play', 'back', 'forward', 'mute', 'down', 'up'];
const PREFS = { resume: true, intro: true, next: false, silence: false, noise: 0, buttons: [], opacity: .5, hover: 1 };
const SIZE = 44, KEPT = 1000;   // of a button's window; videos remembered
let ctx = null, prefs = { ...PREFS }, script = null;
let media = null;   // the one in use: what page.js last said of it, with its wc and frame
let rates = new WeakMap(), watched = {}, saveTimer = null;
const windows = new Map(), drags = new WeakMap();

const cleaned = p => ({
  ...Object.fromEntries(['resume', 'intro', 'next', 'silence'].map(k => [k, typeof p?.[k] === 'boolean' ? p[k] : PREFS[k]])),
  noise: [0, 1, 2, 3].includes(p?.noise) ? p.noise : 0,
  buttons: BUTTONS.filter(b => Array.isArray(p?.buttons) && p.buttons.includes(b)),
  ...Object.fromEntries(['opacity', 'hover'].map(k => [k, Number.isFinite(p?.[k]) ? Math.min(1, Math.max(.1, p[k])) : PREFS[k]])),
});
const rateOf = wc => (wc && rates.get(wc)) || 1;
const forPage = wc => ({ resume: prefs.resume, intro: prefs.intro, next: prefs.next, silence: prefs.silence, noise: prefs.noise, rate: rateOf(wc) });
const webFrames = wc => { try { return (wc.isDestroyed() ? [] : wc.mainFrame?.framesInSubtree || []).filter(f => /^https?:/i.test(f.url)); } catch { return []; } };
const send = (f, ...a) => { try { if (!f || f.isDestroyed()) return false; f.send('sfwb:plus', ...a); return true; } catch { return false; } };
const everyone = f => { for (const wc of allWebContents.getAllWebContents()) for (const x of webFrames(wc)) f(x, wc); };

/** The tab whose speed the panel shows: the one with the media in use, else the one in front. */
const tab = () => media && !media.wc.isDestroyed() ? media.wc : ctx.frontTab();
const state = () => ({ media: media && { title: ctx.tabInfo(media.wc)?.title || '', playing: media.playing, live: media.live, sound: media.sound }, rate: rateOf(tab()), prefs });
let telling = null;
/** The panel and the buttons show what changed. */
function changed() {
  telling ||= setTimeout(() => {
    telling = null;
    if (!ctx) return;
    ctx.emit('state', state());
    for (const [id, w] of windows) if (!w.isDestroyed()) w.webContents.send('sfwb:button', look(id));
  }, 30);
}
function look(id) {
  return { id, opacity: prefs.opacity, hover: prefs.hover, live: !!media, playing: !!media?.playing, muted: !!media?.muted };
}
/** The one in use is gone. Another one the person chose may be playing still: asked again, it says so. What is paused stays out. */
function drop() { media = null; everyone((f, wc) => send(f, 'config', forPage(wc))); changed(); }

/** Whether what a page says is about the media in use from now on. It takes over only when the person chose it, and
 *  something silent never takes over from what is playing. */
const takes = (now, m) => now?.id === m.id || (m.playing && m.chosen && (m.audible || !now?.playing));

// MARK: where videos were left

const file = () => ctx.dataFile('watched.json');
/** A video's name: a hash of the tab's address without what doesn't tell videos apart, so the file names no site. */
function nameOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (/(^|\.)youtube\.com$/.test(u.hostname) && u.searchParams.get('v')) u.search = '?v=' + u.searchParams.get('v');
  for (const k of [...u.searchParams.keys()]) if (/^(t|start|time_continue|si|feature|fbclid|gclid|utm_.*)$/.test(k)) u.searchParams.delete(k);
  if (!/^#!?\//.test(u.hash)) u.hash = '';   // "#/watch/3": an address of its own on some sites
  return crypto.createHash('sha256').update(u.href.replace(/^https?:\/\/(www\.|m\.)?/, '')).digest('hex').slice(0, 32);
}
/** Each entry: [length, time, when]. A page can hold more than one video; the length tells them apart. */
const find = (url, duration) => (watched[nameOf(url)] || []).find(e => Math.abs(e[0] - duration) < 3);
function keep(url, duration, time) {
  const n = nameOf(url);
  if (!n || !(duration > 0)) return;
  const rest = (watched[n] || []).filter(e => Math.abs(e[0] - duration) >= 3);
  if (time > 0) rest.push([Math.round(duration), Math.round(time), Date.now()]); else if (rest.length === (watched[n] || []).length) return;
  if (rest.length) watched[n] = rest.slice(-5); else delete watched[n];
  const names = Object.keys(watched);
  if (names.length > KEPT) {
    const last = k => Math.max(...watched[k].map(e => e[2]));
    for (const k of names.sort((a, b) => last(a) - last(b)).slice(0, names.length - KEPT)) delete watched[k];
  }
  saveTimer ||= setTimeout(save, 3000);
}
function save() { clearTimeout(saveTimer); saveTimer = null; if (ctx) ctx.write(file(), JSON.stringify(watched)); }

// MARK: the floating buttons

/** On a screen: where it was dragged to, else in a row at the bottom right. */
function spot(id) {
  const saved = ctx.storage.get('places')?.[id];
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return onScreen(saved);
  const a = screen.getPrimaryDisplay().workArea;
  return { x: a.x + a.width - 24 - (BUTTONS.length - BUTTONS.indexOf(id)) * (SIZE + 4), y: a.y + a.height - SIZE - 24 };
}
function onScreen(p) {
  const a = screen.getDisplayNearestPoint({ x: Math.round(p.x) + SIZE / 2, y: Math.round(p.y) + SIZE / 2 }).workArea;
  return { x: Math.round(Math.min(a.x + a.width - SIZE, Math.max(a.x, p.x))), y: Math.round(Math.min(a.y + a.height - SIZE, Math.max(a.y, p.y))) };
}
function showButtons() {
  const want = ctx && ctx.mayFloat() ? prefs.buttons : [];
  for (const [id, w] of windows) if (!want.includes(id)) { windows.delete(id); if (!w.isDestroyed()) w.destroy(); }   // not hidden: a window left would keep the app running
  for (const id of want) {
    if (windows.has(id) && !windows.get(id).isDestroyed()) continue;
    const w = ctx.buttonWindow(SIZE);
    windows.set(id, w);
    w.loadURL('sfwb://media-button?' + id).then(() => { if (!w.isDestroyed()) place(w, id); }).catch(() => {});
  }
}
// Tests keep their windows off the screen: `shift` further left and up than the places kept and compared here.
const moveTo = (w, p) => w.setBounds({ x: Math.round(p.x) - ctx.shift, y: Math.round(p.y) - ctx.shift, width: SIZE, height: SIZE });   // with the size: on a scaled screen a window that only moves can grow
const placeOf = w => { const [x, y] = w.getPosition(); return { x: x + ctx.shift, y: y + ctx.shift }; };
/** A screen was unplugged or its size changed: no button stays out of reach. */
function screensChanged() { for (const [id, w] of windows) if (!w.isDestroyed() && w.isVisible()) moveTo(w, spot(id)); }
function place(w, id) {
  moveTo(w, spot(id));
  w.setAlwaysOnTop(true, 'screen-saver');
  w.showInactive();
  w.webContents.send('sfwb:button', look(id));
}
/** What a button's window asks: its look, a press (one that didn't move is a click), a drag. */
function button(wc, op) {
  const [id, w] = [...windows].find(([, x]) => !x.isDestroyed() && x.webContents === wc) || [];
  if (!id) return null;
  const p = screen.getCursorScreenPoint(), d = drags.get(w);
  if (op === 'look') return look(id);
  if (op === 'down') drags.set(w, { p, ...placeOf(w), moved: false });
  if (op === 'move' && d) {
    if (!d.moved && Math.hypot(p.x - d.p.x, p.y - d.p.y) < 5) return null;
    d.moved = true;
    moveTo(w, { x: d.x + p.x - d.p.x, y: d.y + p.y - d.p.y });
  }
  if (op === 'up' && d) {
    drags.delete(w);
    if (!d.moved) return press(id);
    const to = onScreen(placeOf(w));
    moveTo(w, to);
    ctx.storage.set('places', { ...ctx.storage.get('places'), [id]: to });
  }
  if (op === 'cancel') drags.delete(w);
  return null;
}
/** Only ever the media in use. When it is gone, nothing happens. */
function press(id) {
  if (!media || media.wc.isDestroyed() || !send(media.at, 'run', media.id, id)) drop();
}

const calls = {
  state,
  set({ key, value } = {}) {
    if (!Object.hasOwn(PREFS, key)) throw new Error('unknown setting');
    prefs = cleaned({ ...prefs, [key]: value });
    ctx.storage.set('prefs', prefs);
    if (key === 'buttons') showButtons();
    else if (key !== 'opacity' && key !== 'hover') everyone((f, wc) => send(f, 'config', forPage(wc)));
    changed();
    return state();
  },
  rate({ rate } = {}) {
    const wc = tab();
    if (!wc || !Number.isFinite(rate)) return state();
    rates.set(wc, Math.min(3, Math.max(.25, rate)));
    for (const f of webFrames(wc)) send(f, 'config', forPage(wc));
    changed();
    return state();
  },
};

module.exports = {
  start(c) {
    ctx = c;
    for (const e of ['display-removed', 'display-metrics-changed']) screen.on(e, screensChanged);
    prefs = cleaned(ctx.storage.get('prefs'));
    try { watched = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch { watched = {}; }
    everyone(f => send(f, 'start', module.exports.script()));
    showButtons();
  },
  stop() {
    if (!ctx) return;
    save();
    everyone(f => send(f, 'off'));
    for (const e of ['display-removed', 'display-metrics-changed']) screen.off(e, screensChanged);
    media = null;
    rates = new WeakMap();
    ctx = null;
    showButtons();
  },
  script: () => script ??= fs.readFileSync(path.join(ctx.dir, 'page.js'), 'utf8'),
  /** A message from page.js in frame `f` of the tab `wc`. */
  page(f, wc, msg) {
    if (!f || !/^https?:/i.test(f.url) || typeof msg?.frame !== 'string') throw new Error('refused');
    const info = ctx.tabInfo(wc);
    switch (msg.op) {
      case 'hello': return forPage(wc);
      case 'media': {
        const m = Object.fromEntries(['id', 'playing', 'chosen', 'audible', 'muted', 'live', 'sound'].map(k => [k, msg[k]]));
        if (typeof m.id !== 'string' || !takes(media, m)) return {};
        if (media?.wc !== wc) wc.once('destroyed', () => { if (media?.wc === wc) drop(); });
        media = { ...m, wc, at: f, page: msg.frame };
        changed();
        return {};
      }
      case 'gone': if (media?.id === msg.id) drop(); return {};
      case 'bye': if (media?.page === msg.frame) drop(); return {};
      case 'rate': if (Number.isFinite(msg.rate) && msg.rate > 0) { rates.set(wc, Math.min(16, msg.rate)); changed(); } return {};
      case 'resume': return { time: prefs.resume && info && !info.secret ? find(wc.getURL(), Number(msg.duration))?.[1] || 0 : 0 };
      case 'save': if (prefs.resume && info && !info.secret) keep(wc.getURL(), Number(msg.duration), Number(msg.time)); return {};
      case 'next': if (prefs.next && media?.page === msg.frame) send(wc.mainFrame, 'next'); return {};
    }
    throw new Error('unknown request');
  },
  calls, button,
  /** Panic, windows opened and closed: the buttons go or come back. */
  floatChanged: () => { if (ctx) showButtons(); },
  /** Clear History: where videos were left goes too. */
  forget() { watched = {}; if (ctx) save(); },
  test: { nameOf, takes, cleaned, watched: () => watched },
};
