// The portable Windows version: electron-builder's unpacked app with an (almost) empty "data" folder beside it, zipped.
// That folder is what makes it portable (updates.js, main.js). "npm run dist:win" runs this after the installer.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');
const dist = path.join(__dirname, '..', 'dist'), top = path.join(dist, 'portable'), dir = path.join(top, 'SFW Browser');
fs.rmSync(top, { recursive: true, force: true });
fs.cpSync(path.join(dist, 'win-unpacked'), dir, { recursive: true });
if (!fs.existsSync(path.join(dir, 'SFW Browser.exe'))) throw new Error('no app in dist/win-unpacked');
fs.mkdirSync(path.join(dir, 'data'));
fs.writeFileSync(path.join(dir, 'data', 'README.txt'), `SFW Browser keeps everything in this folder: settings, tabs, history, bookmarks.
Don't delete or rename it. Without it the browser uses your Windows profile instead.

To update, replace everything but this folder.

Windows locks cookies and saved passwords to the computer and the user they were saved by, so on another computer you
sign in again. The ones from here are still here when you come back.
`.replace(/\n/g, '\r\n'));
const zip = path.join(dist, `SFW-Browser-Portable-${version}.zip`);
fs.rmSync(zip, { force: true });
// bsdtar, which macOS and Windows both have, writes zips; Git Bash's tar doesn't.
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
execFileSync(tar, ['-a', '-cf', zip, '-C', top, 'SFW Browser'], { stdio: 'inherit' });
fs.rmSync(top, { recursive: true, force: true });
console.log(`${path.basename(zip)}: ${(fs.statSync(zip).size / 1048576).toFixed(0)} MB`);
