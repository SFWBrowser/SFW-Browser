// Puts the VPN's helpers in helpers/<win|mac|linux>/: wireproxy (built from source with Go) and Tor (the Tor Project's
// expert bundle, checked against pinned checksums), with their licences. Usage: node scripts/helpers.js [win32|linux|darwin]
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const platform = process.argv[2] || process.platform;
const WIREPROXY = 'v1.1.3', TOR = '16.0.4';
const TOR_BUNDLES = {
  win32: ['windows-x86_64', 'a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9'],
  linux: ['linux-x86_64', 'a5ac5838df392c793e98170ff86b4de01d85e9ac11a6471e5c8b6b60c83fc6c7'],
  darwin: [process.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64',
    process.arch === 'arm64' ? 'cad68d130daeaa24a10a6dd3c42174f5c20cbc0a91e84a9e0a88422fafebf0c8' : 'ef8d2b4e251b4649816caccac4b1006c0b44aa1d61ee7f08f3e10bb7724a6fd0'],
};
// Named like electron-builder's ${os}: win, mac, linux.
const out = path.join(__dirname, '..', 'helpers', { win32: 'win', darwin: 'mac' }[platform] || platform);
const ext = platform === 'win32' ? '.exe' : '';
fs.mkdirSync(out, { recursive: true });
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts }).toString();

if (!fs.existsSync(path.join(out, 'wireproxy' + ext))) {
  const src = JSON.parse(run('go', ['mod', 'download', '-json', `github.com/whyvl/wireproxy@${WIREPROXY}`], { cwd: os.tmpdir() })).Dir;
  run('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', path.join(out, 'wireproxy' + ext), './cmd/wireproxy'], {
    cwd: src, env: { ...process.env, CGO_ENABLED: '0', GOOS: platform === 'win32' ? 'windows' : platform, GOARCH: platform === 'darwin' ? process.arch.replace('x64', 'amd64') : 'amd64' } });
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(out, 'wireproxy-LICENSE.txt'));
  fs.chmodSync(path.join(out, 'wireproxy-LICENSE.txt'), 0o644);
}

if (!fs.existsSync(path.join(out, 'tor' + ext))) {
  const [name, sum] = TOR_BUNDLES[platform];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfwb-tor-'));
  const file = path.join(tmp, 'tor.tar.gz');
  run('curl', ['-fsSL', '-o', file, `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR}/tor-expert-bundle-${name}-${TOR}.tar.gz`]);
  if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== sum) throw new Error('Tor download checksum mismatch');
  run('tar', ['xzf', 'tor.tar.gz'], { cwd: tmp });
  for (const f of fs.readdirSync(path.join(tmp, 'tor'))) {
    const p = path.join(tmp, 'tor', f);
    if (fs.statSync(p).isFile() && !f.startsWith('tor-gencert')) fs.copyFileSync(p, path.join(out, f));
  }
  fs.writeFileSync(path.join(out, 'tor-LICENSES.txt'),
    fs.readdirSync(path.join(tmp, 'docs')).map(f => fs.readFileSync(path.join(tmp, 'docs', f), 'utf8')).join('\n\n'));
  fs.rmSync(tmp, { recursive: true, force: true });
}
// macOS kills unsigned or re-packed binaries: sign them ad hoc.
if (platform === 'darwin' && process.platform === 'darwin') {
  for (const f of fs.readdirSync(out)) if (!f.endsWith('.txt')) run('codesign', ['--force', '--sign', '-', path.join(out, f)]);
}
console.log('helpers in', out, fs.readdirSync(out).join(', '));
