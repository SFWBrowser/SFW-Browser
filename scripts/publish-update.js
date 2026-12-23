#!/usr/bin/env node
// Lets the apps update to a published release: checks its files, then signs update.json and adds it to the release.
// Until that is there, the apps stay on their version. Usage: node scripts/publish-update.js 0.6.1
// The key is ~/.config/sfwb/update-key.pem, on no server and in no repository. If it is lost, installed apps can't be
// updated any more; if it leaks, whoever has it (and the release page) can. Its public half is in updates.swift and desktop/lib.js.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lib = require('../desktop/lib');
const version = process.argv[2], REPO = 'SFWBrowser/SFW-Browser', tag = 'v' + version;
if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('usage: publish-update.js <version>');
const env = { ...process.env, GH_TOKEN: execFileSync('gh', ['auth', 'token', '--user', 'SFWBrowser'], { encoding: 'utf8' }).trim() };
const gh = (...a) => execFileSync('gh', a, { env, encoding: 'utf8' });
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-publish-'));
try {
  gh('release', 'download', tag, '-R', REPO, '-D', T);
  const sums = Object.fromEntries(fs.readFileSync(path.join(T, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').map(l => l.split(/\s+\*?/).reverse()));
  const files = {};
  for (const [os_, name] of Object.entries({ mac: `SFW-Browser-macOS-${version}.zip`, win: `SFW-Browser-Setup-${version}.exe`, linux: `SFW-Browser-${version}.AppImage` })) {
    const d = fs.readFileSync(path.join(T, name)), sha256 = crypto.createHash('sha256').update(d).digest('hex');
    if (sums[name] !== sha256) throw new Error(`${name} doesn't match SHA256SUMS.txt`);
    files[os_] = { name, size: d.length, sha256 };
  }
  // The macOS app, whole: releases up to 0.5.1 went out without wireproxy.
  const app = path.join(T, 'x', 'SFW Browser.app');
  execFileSync('ditto', ['-x', '-k', path.join(T, files.mac.name), path.join(T, 'x')]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  for (const f of ['SFWB', 'wireproxy', 'tor', 'aria2c']) {
    const archs = execFileSync('lipo', ['-archs', path.join(app, 'Contents/MacOS', f)], { encoding: 'utf8' });
    if (!archs.includes('arm64') || !archs.includes('x86_64')) throw new Error(`${f} isn't universal`);
  }
  if (execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim() !== version) throw new Error('the macOS app has another version');
  const signed = JSON.stringify({ version, files });
  const key = fs.readFileSync(path.join(os.homedir(), '.config/sfwb/update-key.pem'));
  const out = JSON.stringify({ signed, signature: crypto.sign(null, Buffer.from(signed), key).toString('base64') });
  if (!lib.updateManifest(out, lib.UPDATE_KEY)) throw new Error("the key isn't the one the apps trust");
  fs.writeFileSync(path.join(T, 'update.json'), out);
  gh('release', 'upload', tag, path.join(T, 'update.json'), '-R', REPO, '--clobber');
  console.log(`update.json is on ${tag}: the apps update to ${version}\n${signed}`);
} finally { fs.rmSync(T, { recursive: true, force: true }); }
