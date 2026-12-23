// The environment every end-to-end test starts the app with. SFWB_HEADLESS: its windows open off screen and never take
// the focus or come to the front, and there's no Dock icon, so a test run doesn't get in the way. SFWB_SHOW=1, for a
// screen nobody uses (CI), shows them: a few of app.e2e.js's checks need the focus or a real position. SFWB_LOCAL_ONLY keeps everything on this computer: pages and
// the ad blocker resolve no host name but 127.0.0.1 and localhost, WARP registers at and connects to 127.0.0.1, and Tor
// never goes online. That holds even when a settings file is lost and the VPN falls back to its default, WARP.
// The helpers the app starts (wireproxy, tor, aria2c; their arguments name the user data folder) are ended when the test
// process exits, however it exits.
const { execFileSync } = require('node:child_process');
const folders = new Set();
process.on('exit', () => { for (const f of folders) try { execFileSync('pkill', ['-f', f]); } catch {} });
process.on('SIGINT', () => process.exit(130));
module.exports = (userData, more = {}) => {
  folders.add(userData);
  return { ...process.env, SFWB_USER_DATA: userData, SFWB_LOCAL_ONLY: '1', SFWB_HEADLESS: process.env.SFWB_SHOW ? '' : '1', ...more };
};
