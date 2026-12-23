// The ad blocker: public filter lists run by Ghostery's engine, so ads, trackers and ad pop-ups are never loaded.
// It can be turned off everywhere, or only on the sites you want to support.
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, net, webContents } = require('electron');
const { ElectronBlocker, Request } = require('@ghostery/adblocker-electron');
const { adActive } = require('./lib');

// Ghostery's copies of uBlock Origin's lists and scriptlet resources, at the commit of the installed @ghostery/adblocker
// (2.20.3, its package.json gitHead), never the moving master branch: the scriptlets run inside pages. The unit tests
// check this against the installed package, so updating the package means updating this too.
const GHOSTERY_COMMIT = '6f0610bf5eec1f31c4975ce0e707cdf47023e5b5';
const pinned = url => url.replace('/ghostery/adblocker/master/', `/ghostery/adblocker/${GHOSTERY_COMMIT}/`);
const UBO = pinned('https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin');
const LISTS = process.env.SFWB_LISTS ? process.env.SFWB_LISTS.split(',') : [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  'https://filters.adtidy.org/extension/ublock/filters/13.txt',   // AdGuard Turkish
  // uBlock Origin's own rules, which carry the scriptlets that stop YouTube's in-video ads.
  `${UBO}/filters.txt`,
  `${UBO}/quick-fixes.txt`,
];
const REFRESH_EVERY = 4 * 24 * 3600 * 1000;

let blocker = null;
let updating = false;
let retryTimer = null, retryDelay = 0;   // after a failed download (offline, say): tried again later, less often each time
let status = 'Not loaded yet';
let settings;      // { get enabled, get allowed, lastUpdate } supplied by main.js
let onChange = () => {};

const cacheFile = () => path.join(app.getPath('userData'), 'adblock-engine.bin');

/** The address of the page a request belongs to. */
function pageURL(details) {
  if (details.resourceType === 'mainFrame') return details.url;
  const wc = details.webContentsId && webContents.fromId(details.webContentsId);
  return wc ? wc.getURL() : '';
}

/** Whether ads are blocked on this page. */
function activeFor(url) {
  return adActive(url, settings.enabled, settings.allowed);
}

function onBeforeRequest(details, cb) {
  if (!blocker || !details.webContentsId || !activeFor(pageURL(details))) return cb({});
  blocker.onBeforeRequest(details, cb);
}
function onHeadersReceived(details, cb) {
  if (!blocker || !details.webContentsId || !activeFor(pageURL(details))) return cb({});
  blocker.onHeadersReceived(details, cb);
}

/** Whether a pop-up from `opener` to `url` is an ad: the lists block its address. */
function isAdPopup(url, opener) {
  if (!blocker || !activeFor(opener)) return false;
  const { match } = blocker.match(Request.fromRawDetails({ url, sourceUrl: opener, type: 'sub_frame' }));
  return !!match;
}

/** Blocks in a session's pages: the tabs', and the private tabs'. */
function attach(session) {
  session.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, onBeforeRequest);
  session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, onHeadersReceived);
}

function start(session, s, changed, online) {
  settings = s;
  onChange = changed;
  attach(session);
  // Cosmetic filters and scriptlets: Ghostery's preload asks for them; answered only where blocking is on.
  ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (e, url, msg) => {
    if (blocker && /^https?:/.test(e.senderFrame?.url || '') && activeFor(e.sender.getURL())) return blocker.onInjectCosmeticFilters(e, url, msg);
  });
  ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', () => blocker?.config.enableMutationObserver ?? false);

  // Use the engine built last time, and rebuild it when it's old.
  let age = Infinity;
  try {
    blocker = ElectronBlocker.deserialize(fs.readFileSync(cacheFile()));
    age = Date.now() - (settings.lastUpdate || 0);
    status = 'Up to date';
  } catch {}
  // Downloads wait until the network is ready (the VPN connected or given up): before that every request fails.
  if (age > REFRESH_EVERY) Promise.resolve(online).then(update);
}

/** Downloads the lists, builds a new engine and swaps it in. */
async function update() {
  if (updating) return;
  updating = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  status = 'Updating…';
  onChange();
  try {
    // fromLists also fetches resources.json from master by itself: that goes to the pinned commit too.
    // SFWB_LOCAL_ONLY (the tests): no scriptlet resources, which only GitHub has.
    const fetchText = url => process.env.SFWB_LOCAL_ONLY && !LISTS.includes(url) ? Promise.resolve(new Response('{}'))
      : net.fetch(pinned(url)).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r; });
    const fresh = await ElectronBlocker.fromLists(fetchText, LISTS, { loadNetworkFilters: true, loadCosmeticFilters: true, enableCompression: true });
    fs.writeFileSync(cacheFile(), fresh.serialize());
    blocker = fresh;
    settings.lastUpdate = Date.now();
    status = 'Up to date';
    retryDelay = 0;
  } catch (e) {
    status = blocker ? 'Couldn\'t update the lists; using the last copy' : 'Couldn\'t download the lists. Check the connection.';
    console.error('ad blocker update:', e.message);
    // 1 minute, 2, 4 … half an hour; sooner when the network comes back (retryNow).
    retryDelay = Math.min(30 * 60000, (retryDelay || 30000) * 2);
    retryTimer = setTimeout(update, retryDelay);
  }
  updating = false;
  onChange();
}

/** The network is back (the VPN connected, the computer woke up): a download that failed is tried again now. */
function retryNow() { if (retryTimer) update(); }

module.exports = { start, attach, update, retryNow, activeFor, isAdPopup, status: () => status, ready: () => !!blocker, GHOSTERY_COMMIT, LISTS, pinned };
