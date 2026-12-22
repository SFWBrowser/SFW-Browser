// Puts the helpers in helpers/<win|mac|linux>/: wireproxy (built from source with Go), Tor (the Tor Project's expert
// bundle) and aria2c for Fast Downloads, all checked against pinned checksums, with their licences. They are fetched here,
// at build time, never by the app. (Video Downloader's yt-dlp and ffmpeg aren't bundled: the app downloads them when
// that plugin is turned on; see ../../scripts/video-helpers.sh.) Usage: node scripts/helpers.js [win32|linux|darwin]
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const platform = process.argv[2] || process.platform;
const WIREPROXY = 'v1.1.3', TOR = '16.0.4', ARIA2 = '1.37.0';
const TOR_BUNDLES = {
  win32: ['windows-x86_64', 'a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9'],
  linux: ['linux-x86_64', 'a5ac5838df392c793e98170ff86b4de01d85e9ac11a6471e5c8b6b60c83fc6c7'],
  darwin: [process.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64',
    process.arch === 'arm64' ? 'cad68d130daeaa24a10a6dd3c42174f5c20cbc0a91e84a9e0a88422fafebf0c8' : 'ef8d2b4e251b4649816caccac4b1006c0b44aa1d61ee7f08f3e10bb7724a6fd0'],
};
// aria2 (GPL-2.0-or-later with the OpenSSL exception). Windows: the aria2 project's own release. Linux x64: the static
// musl build of abcfy2/aria2-static-build (built in GitHub Actions from the same aria2 release), which runs on any
// distribution. macOS (only for running from source; the app's own copy comes from build.sh): built here from the source.
const ARIA2_SRC = [`https://github.com/aria2/aria2/releases/download/release-${ARIA2}/aria2-${ARIA2}.tar.gz`,
  '8e7021c6d5e8f8240c9cc19482e0c8589540836747744724d86bf8af5a21f0e8'];
const ARIA2_BIN = {
  win32: [`https://github.com/aria2/aria2/releases/download/release-${ARIA2}/aria2-${ARIA2}-win-64bit-build1.zip`,
    '67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288'],
  linux: [`https://github.com/abcfy2/aria2-static-build/releases/download/${ARIA2}/aria2-x86_64-linux-musl_static.zip`,
    'e0a09b12ef67f35f8a8e4fdddbec851d235b7c31da549d0578bff459032b499a'],
};
// Named like electron-builder's ${os}: win, mac, linux.
const out = path.join(__dirname, '..', 'helpers', { win32: 'win', darwin: 'mac' }[platform] || platform);
const ext = platform === 'win32' ? '.exe' : '';
fs.mkdirSync(out, { recursive: true });
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts }).toString();
/** Downloads url into a new temporary folder and checks its SHA-256; returns [folder, file]. */
function fetchPinned(url, sum) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-helper-'));
  const file = path.join(tmp, path.basename(url));
  run('curl', ['-fsSL', '-o', file, url]);
  if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== sum) throw new Error(`checksum mismatch: ${url}`);
  return [tmp, file];
}

if (!fs.existsSync(path.join(out, 'wireproxy' + ext))) {
  const src = JSON.parse(run('go', ['mod', 'download', '-json', `github.com/whyvl/wireproxy@${WIREPROXY}`], { cwd: os.tmpdir() })).Dir;
  run('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', path.join(out, 'wireproxy' + ext), './cmd/wireproxy'], {
    cwd: src, env: { ...process.env, CGO_ENABLED: '0', GOOS: platform === 'win32' ? 'windows' : platform, GOARCH: platform === 'darwin' ? process.arch.replace('x64', 'amd64') : 'amd64' } });
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(out, 'wireproxy-LICENSE.txt'));
  fs.chmodSync(path.join(out, 'wireproxy-LICENSE.txt'), 0o644);
}

if (!fs.existsSync(path.join(out, 'tor' + ext))) {
  const [name, sum] = TOR_BUNDLES[platform];
  const [tmp, file] = fetchPinned(`https://archive.torproject.org/tor-package-archive/torbrowser/${TOR}/tor-expert-bundle-${name}-${TOR}.tar.gz`, sum);
  run('tar', ['xzf', path.basename(file)], { cwd: tmp });   // by name: GNU tar would read "C:" in a path as a host name
  for (const f of fs.readdirSync(path.join(tmp, 'tor'))) {
    const p = path.join(tmp, 'tor', f);
    if (fs.statSync(p).isFile() && !f.startsWith('tor-gencert')) fs.copyFileSync(p, path.join(out, f));
  }
  fs.writeFileSync(path.join(out, 'tor-LICENSES.txt'),
    fs.readdirSync(path.join(tmp, 'docs')).map(f => fs.readFileSync(path.join(tmp, 'docs', f), 'utf8')).join('\n\n'));
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (!fs.existsSync(path.join(out, 'aria2c' + ext))) {
  const [src, tarball] = fetchPinned(...ARIA2_SRC);
  run('tar', ['xzf', path.basename(tarball)], { cwd: src });
  const tree = path.join(src, `aria2-${ARIA2}`);
  if (platform === 'darwin') {
    // The system's diff first: some SDKs put a diff on PATH that confuses configure.
    const env = { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
    run('./configure', ['--with-appletls', '--without-gnutls', '--without-openssl', '--without-libxml2', '--without-libexpat',
      '--without-sqlite3', '--without-libssh2', '--without-libcares', '--disable-nls'], { cwd: tree, env });
    run('make', ['-j8'], { cwd: tree, env });
    fs.copyFileSync(path.join(tree, 'src', 'aria2c'), path.join(out, 'aria2c'));
  } else {
    const [tmp, zip] = fetchPinned(...ARIA2_BIN[platform]);
    // bsdtar (Windows, macOS) reads zip files; on Linux, unzip.
    if (process.platform === 'linux') run('unzip', ['-q', path.basename(zip)], { cwd: tmp }); else run('tar', ['xf', path.basename(zip)], { cwd: tmp });
    const bin = fs.readdirSync(tmp, { recursive: true }).find(f => path.basename(f) === 'aria2c' + ext);
    fs.copyFileSync(path.join(tmp, bin), path.join(out, 'aria2c' + ext));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  fs.chmodSync(path.join(out, 'aria2c' + ext), 0o755);
  fs.writeFileSync(path.join(out, 'aria2c-LICENSE.txt'), [
    `aria2 ${ARIA2}, used by the Fast Downloads plugin, is free software under the GNU General Public License, version 2 or`,
    'later, with an exception for linking OpenSSL. Its source code is at',
    `https://github.com/aria2/aria2/releases/tag/release-${ARIA2} (${path.basename(ARIA2_SRC[0])}, SHA-256 ${ARIA2_SRC[1]}).`,
    { win32: `This copy is the aria2 project's Windows build: ${ARIA2_BIN.win32[0]}`,
      linux: `This copy is the static build of https://github.com/abcfy2/aria2-static-build (release ${ARIA2}), whose build scripts\n`
        + `name the versions of the libraries linked into it (OpenSSL, c-ares, libssh2, SQLite, zlib, libxml2): ${ARIA2_BIN.linux[0]}`,
      darwin: 'This copy was built from that source with Apple TLS.' }[platform],
    '', fs.readFileSync(path.join(tree, 'COPYING'), 'utf8'), '', fs.readFileSync(path.join(tree, 'LICENSE.OpenSSL'), 'utf8'),
  ].join('\n'));
  fs.rmSync(src, { recursive: true, force: true });
}
// Video Downloader's helpers, left by older builds, don't ship.
for (const f of ['yt-dlp', 'yt-dlp-LICENSE.txt', 'ffmpeg' + ext, 'ffmpeg-LICENSE.txt', 'ffmpeg-SOURCE.txt']) fs.rmSync(path.join(out, f), { recursive: true, force: true });
// macOS kills unsigned or re-packed binaries: sign them ad hoc.
if (platform === 'darwin' && process.platform === 'darwin') {
  for (const f of fs.readdirSync(out)) if (!f.endsWith('.txt') && fs.statSync(path.join(out, f)).isFile()) run('codesign', ['--force', '--sign', '-', path.join(out, f)]);
}
console.log('helpers in', out, fs.readdirSync(out).join(', '));
