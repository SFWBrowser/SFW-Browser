// Shared by the site's functions. Files starting with "_" are not routes.
// Env: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL + KV_REST_API_TOKEN),
// HASH_PEPPER (set it: a long random secret, so someone holding only the Redis token can't brute-force IPv4s from the hashes),
// GITHUB_TOKEN (optional, raises GitHub's rate limit for the download counts).
const crypto = require('node:crypto');

const REDIS_URL = () => process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

/** Runs Redis commands through Upstash's REST pipeline: redis(['INCR', 'k'], ['GET', 'j']) -> [result, result]. */
async function redis(...cmds) {
  if (!REDIS_URL() || !REDIS_TOKEN()) throw new Error('redis-not-configured');
  const r = await fetch(REDIS_URL().replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error(`redis-${r.status}`);
  const out = await r.json();
  for (const o of out) if (o.error) throw new Error('redis-error');
  return out.map(o => o.result);
}

const day = () => new Date().toISOString().slice(0, 10);

// The day's salt, kept by a warm function instance so Redis is asked for it once a day, not on every request.
let salt = { day: '', value: '' };

/** A hash of the visitor's IP that changes every day: the salt is random, lives in Redis for 48 h and is then gone, so old hashes can't be recomputed.
 *  HASH_PEPPER never reaches Redis, so the Redis contents alone aren't enough to test guesses either. No IP is stored. */
async function visitorHash(req) {
  const today = day();
  if (salt.day !== today) {
    const key = `salt:${today}`;
    const [, value] = await redis(['SET', key, crypto.randomBytes(16).toString('hex'), 'EX', '172800', 'NX'], ['GET', key]);
    salt = { day: today, value };
  }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '';
  return crypto.createHmac('sha256', process.env.HASH_PEPPER || '').update(`${salt.value}|${ip}`).digest('hex');
}

const PLATFORMS = { mac: /macos.*\.zip$/i, win: /\.exe$/i, linux: /\.appimage$/i };
const PORTABLE = /portable.*\.zip$/i;   // Windows too: counted there, with a link of its own
const RELEASES = 'https://api.github.com/repos/SFWBrowser/SFW-Browser/releases?per_page=100';

/** The newest release's file for each system: { version, files: { mac: { name, url, size }, ... } }, or null. */
function latest(releases) {
  const rel = releases.find(r => !r.draft && !r.prerelease);   // what GitHub's /releases/latest answers
  if (!rel) return null;
  const files = {};
  for (const [os, re] of Object.entries({ ...PLATFORMS, portable: PORTABLE })) {
    const a = (rel.assets || []).find(x => re.test(x.name));
    if (a) files[os] = { name: a.name, url: a.browser_download_url, size: a.size };
  }
  return { version: rel.tag_name, files };
}

let mem = null;   // this instance's copy of the Redis entry, so a warm instance doesn't ask Redis either

/** Download counts and the newest release from GitHub, cached for 10 minutes. If GitHub fails, the last good answer is used and GitHub isn't asked again for 10 minutes. */
async function downloads() {
  if (mem && Date.now() - mem.t < 600e3) return mem.d;
  const [cached] = await redis(['GET', 'downloads']).catch(() => [null]);
  const old = cached ? JSON.parse(cached) : mem;
  if (old && Date.now() - old.t < 600e3) return (mem = old).d;
  try {
    // ponytail: first 100 releases only; page through Link headers if there are ever more.
    const r = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sfwbrowser-site',
      ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }) } });
    if (!r.ok) throw new Error(`github-${r.status}`);
    // Only the browser's own releases: helpers-video-1 and the like hold files the app fetches by itself.
    const releases = (await r.json()).filter(rel => /^v\d/.test(rel.tag_name));
    const d = { total: 0, mac: 0, win: 0, linux: 0, release: latest(releases) };
    for (const rel of releases) for (const a of rel.assets || []) {
      for (const [os, re] of [...Object.entries(PLATFORMS), ['win', PORTABLE]]) if (re.test(a.name)) { d[os] += a.download_count; d.total += a.download_count; }
    }
    mem = { t: Date.now(), d };
    await redis(['SET', 'downloads', JSON.stringify(mem)]).catch(() => {});
    return d;
  } catch {
    mem = { t: Date.now(), d: old ? old.d : null };
    await redis(['SET', 'downloads', JSON.stringify(mem)]).catch(() => {});   // back off instead of asking on every request
    return mem.d;
  }
}

/** { visitors, visits, downloads, platforms, release }; a part that can't be read is null. known: { visitors, visits } already read. */
async function stats(known) {
  const [counts, dl] = await Promise.all([
    known ? [known.visitors, known.visits] : redis(['GET', 'visitors'], ['GET', 'visits']).catch(() => null),
    downloads().catch(() => null),
  ]);
  return {
    visitors: counts ? Number(counts[0] || 0) : null,
    visits: counts ? Number(counts[1] || 0) : null,
    downloads: dl ? dl.total : null,
    platforms: dl ? { mac: dl.mac, win: dl.win, linux: dl.linux } : null,
    release: dl?.release || null,
  };
}

/** The JSON object body, or null if it is missing or malformed; 'too-big' past max bytes. Vercel has usually parsed it already. */
function readJSON(req, max) {
  if (Number(req.headers['content-length']) > max) return 'too-big';
  let b;
  try { b = req.body; } catch { return null; }   // Vercel's getter throws on malformed JSON
  if (typeof b === 'string' || Buffer.isBuffer(b)) {
    if (b.length > max) return 'too-big';
    try { b = JSON.parse(b.toString()); } catch { return null; }
  }
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

module.exports = { redis, visitorHash, downloads, stats, readJSON, send };
