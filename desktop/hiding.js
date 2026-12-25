// A disguise for the taskbar (another icon and name, after the panic shortcut or all the time), and pausing when the
// sound moves to another output. The opacity panel and letting clicks through are in main.js (Win).
const { app, nativeImage } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BUILT_IN = [['notes', 'Notes'], ['spreadsheet', 'Spreadsheet'], ['calculator', 'Calculator'], ['calendar', 'Calendar']];
const NAME = 'SFW Browser', APP_ID = 'app.sfwb.browser';
const DIR = path.join(__dirname, 'inject');
const customFile = () => path.join(app.getPath('userData'), 'disguise.png');

const name = (id, S) => id === 'custom' ? S.disguiseName || 'Document' : BUILT_IN.find(b => b[0] === id)?.[1] || NAME;
function image(id) {
  const f = id === 'custom' ? customFile() : BUILT_IN.some(b => b[0] === id) && path.join(DIR, 'disguises', id + '.png');
  try { const i = f && nativeImage.createFromBuffer(fs.readFileSync(f)); return i && !i.isEmpty() ? i : null; } catch { return null; }   // read by Node: also from inside the packed app
}
/** Takes a picture as the custom disguise: a copy, so it stays when the original is moved. False when it isn't one. */
function setCustom(file, S) {
  let i = nativeImage.createFromPath(file);
  if (i.isEmpty()) return false;
  const { width, height } = i.getSize();
  if (Math.max(width, height) > 512) i = i.resize(width > height ? { width: 512 } : { height: 512 });
  fs.writeFileSync(customFile(), i.toPNG());
  S.disguiseName = path.basename(file, path.extname(file)).slice(0, 40) || 'Document';
  return true;
}
/** An .ico holding one PNG: what the Windows taskbar takes. */
function ico(png) {
  const h = Buffer.alloc(22);
  h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4);   // an icon file with one picture; its size bytes stay 0: 256 px
  h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12); h.writeUInt32LE(png.length, 14); h.writeUInt32LE(22, 18);
  return Buffer.concat([h, png]);
}

let worn = null;
const title = S => worn ? name(worn, S) : NAME;
/** Puts the disguise on or off every browser window; `only`: one that just opened. */
function apply(S, wins, panicked, only = null) {
  const img = S.disguise && (S.disguiseAlways || panicked) ? image(S.disguise) : null;
  const want = img ? S.disguise : null;
  if (!want && !worn) return;
  worn = want;
  const icon = img || nativeImage.createFromBuffer(fs.readFileSync(path.join(DIR, 'icon.png')));
  let file = process.execPath;
  if (process.platform === 'win32' && want) {
    file = path.join(app.getPath('userData'), `disguise-${want}.ico`);
    fs.writeFileSync(file, ico(icon.resize({ width: 256, height: 256 }).toPNG()));
  }
  for (const w of only ? [only] : wins) {
    w.win.setTitle(title(S));
    if (process.platform === 'darwin') continue;   // for development only
    w.win.setIcon(icon);
    // An app identity of its own, so the taskbar doesn't put it under the browser's pinned icon.
    if (process.platform === 'win32') w.win.setAppDetails({ appId: want ? `${APP_ID}.${want}` : APP_ID, appIconPath: file, appIconIndex: 0,
      relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: title(S) });
  }
}

// MARK: sound output

/** Looks at the output twice a second, but only while a tab can be heard; `ask` gives a text naming the output. */
function watchSound({ audible, ask, enabled, changed }) {
  let last = null, busy = false;
  const check = async () => {
    if (busy) return;
    if (!enabled() || !audible()) { last = null; return; }
    busy = true;
    try {
      const now = await ask();
      if (now && last && now !== last) changed();
      last = now || last;
    } catch {} finally { busy = false; }
  };
  setInterval(check, 500).unref?.();
  return check;
}

/** Linux: Chromium doesn't say which output the default one is, so the sound system is asked: the default sink and its port
 *  (speakers and the headphone jack are often two ports of one sink). null where pactl is missing. */
function sinkInUse(info, sinks) {
  const name = /^Default Sink: (.+)$/m.exec(info)?.[1];
  if (!name) return null;
  const block = sinks.split(/^Sink #/m).find(b => b.split('\n').some(l => l.trim() === 'Name: ' + name)) || '';
  return `${name} ${/^\s*Active Port: (.+)$/m.exec(block)?.[1] || ''}`.trim();
}
const pactl = (...a) => new Promise(done => execFile('pactl', a, { env: { ...process.env, LC_ALL: 'C' }, timeout: 2000, maxBuffer: 4 << 20 }, (e, out) => done(e ? '' : out)));
const linuxOutput = async () => sinkInUse(await pactl('info'), await pactl('list', 'sinks'));

module.exports = { sinkInUse, linuxOutput, BUILT_IN, APP_ID, name, image, setCustom, ico, apply, title, worn: () => worn, watchSound };
