// Run: node tests/test-site-api.js
// Checks the site's functions (site/api) against an in-memory Upstash, a stubbed GitHub and a stubbed Resend: nothing leaves the machine.
// fakes() is also used by a local dev server for browser tests.
const assert = require('node:assert/strict');
const path = require('node:path');

const REDIS = 'http://fake-redis.test';

/** Replaces fetch for Upstash, GitHub and Resend. Returns the fake state: db, mails, resend mode ('ok' | 'refuse-first' | 'no-reply-to' | 'down'), releases. */
function fakes() {
  const realFetch = globalThis.fetch;
  const asset = (name, n) => ({ name, download_count: n, size: 50e6, browser_download_url: 'https://github.test/' + name });
  const state = { db: new Map(), mails: [], resend: 'ok', github: 'ok', githubCalls: 0, commands: 0,
    releases: [{ tag_name: 'helpers-video-9', prerelease: false, assets: [asset('ffmpeg-macos.zip', 900), asset('yt-dlp.tar.gz', 900)] },
      { tag_name: 'v0.5.0-rc1', prerelease: true, assets: [asset('SFW-Browser-macOS-0.5.0.zip', 7)] },
      { tag_name: 'v0.4.0', assets: [asset('SFW-Browser-macOS-0.4.0.zip', 1193), asset('SFW-Browser-Portable-0.4.0.zip', 100), asset('SFW-Browser-Setup-0.4.0.exe', 3300), asset('SFW-Browser-0.4.0.AppImage', 560)] }] };
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: REDIS, UPSTASH_REDIS_REST_TOKEN: 'token', RESEND_API_KEY: 're_test',
    REPORT_TO: 'to@example.test', REPORT_TO_FALLBACK: 'fallback@example.test' });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const run = ([cmd, key, ...a]) => {
    const db = state.db;
    switch (cmd) {
      case 'GET': return db.has(key) ? String(db.get(key)) : null;
      case 'SET': if (a.includes('NX') && db.has(key)) return null; db.set(key, a[0]); return 'OK';
      case 'INCR': db.set(key, Number(db.get(key) || 0) + 1); return db.get(key);
      case 'SADD': { const s = db.get(key) || new Set(); db.set(key, s); const had = s.has(a[0]); s.add(a[0]); return had ? 0 : 1; }
      case 'EXPIRE': return db.has(key) ? 1 : 0;
      default: throw new Error('fake redis: ' + cmd);
    }
  };
  globalThis.fetch = async (url, opt = {}) => {
    url = String(url);
    if (url.startsWith(REDIS)) {
      assert.equal(opt.headers.Authorization, 'Bearer token');
      if (state.redisDown) return json(500, { error: 'down' });
      if (state.redisQuota) return json(400, { error: 'ERR max daily request limit exceeded' });
      const cmds = JSON.parse(opt.body);
      state.commands += cmds.length;
      return json(200, cmds.map(c => ({ result: run(c) })));
    }
    if (url.startsWith('https://api.github.com/')) {
      state.githubCalls++; state.githubAuth = opt.headers?.Authorization;
      return state.github === 'ok' ? json(200, state.releases) : json(403, { message: 'rate limit' });
    }
    if (url === 'https://api.resend.com/emails') {
      const m = JSON.parse(opt.body);
      if (state.resend === 'down') return json(500, { message: 'down' });
      if (state.resend === 'no-reply-to' && m.reply_to) return json(422, { statusCode: 422, name: 'validation_error', message: 'Invalid `reply_to` field.' });
      if (state.resend === 'refuse-first' && m.to[0] !== process.env.REPORT_TO_FALLBACK) return json(403, { message: 'testing emails only' });
      state.mails.push(m);
      return json(200, { id: 'x' });
    }
    if (/^https?:\/\/127\.0\.0\.1[:/]/.test(url)) return realFetch(url, opt);
    throw new Error('blocked request to ' + url);
  };
  return state;
}

/** Calls a handler the way Vercel does: body already parsed, res a Node response. */
async function call(handler, { method = 'POST', body, headers = {} } = {}) {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b ? JSON.parse(b) : undefined; } };
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const req = { method, headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'UA', 'content-type': 'application/json', 'content-length': String(raw?.length || 0), ...headers },
    socket: { remoteAddress: '127.0.0.1' }, body };
  await handler(req, res);
  return res;
}

if (require.main === module) (async () => {
  const state = fakes();
  const api = name => require(path.join(__dirname, '..', 'site', 'api', name));
  const hit = api('hit.js'), stats = api('stats.js'), report = api('report.js');

  // visits and unique visitors: one visit per address per 30 minutes, visitors by address only
  let r = await call(hit);
  const files = { mac: { name: 'SFW-Browser-macOS-0.4.0.zip', url: 'https://github.test/SFW-Browser-macOS-0.4.0.zip', size: 50e6 },
    win: { name: 'SFW-Browser-Setup-0.4.0.exe', url: 'https://github.test/SFW-Browser-Setup-0.4.0.exe', size: 50e6 },
    linux: { name: 'SFW-Browser-0.4.0.AppImage', url: 'https://github.test/SFW-Browser-0.4.0.AppImage', size: 50e6 },
    portable: { name: 'SFW-Browser-Portable-0.4.0.zip', url: 'https://github.test/SFW-Browser-Portable-0.4.0.zip', size: 50e6 } };
  assert.deepEqual(r.body, { ok: true, counted: true, visitors: 1, visits: 1, downloads: 5160, platforms: { mac: 1200, win: 3400, linux: 560 },
    release: { version: 'v0.4.0', files } }, 'the newest release that is not a prerelease');
  assert.equal(state.githubAuth, undefined, 'no GitHub token, no Authorization');
  r = await call(hit);
  assert.deepEqual([r.body.counted, r.body.visitors, r.body.visits], [false, 1, 1], 'repeat within 30 minutes not counted');
  r = await call(hit, { headers: { 'user-agent': 'Other' } });
  assert.deepEqual([r.body.counted, r.body.visitors, r.body.visits], [false, 1, 1], 'another user agent is the same visitor');
  const gates = [...state.db.keys()].filter(k => k.startsWith('hit:'));
  assert.equal(gates.length, 1);
  state.db.delete(gates[0]);   // the 30 minutes are up
  r = await call(hit, { headers: { 'user-agent': 'Other' } });
  assert.deepEqual([r.body.counted, r.body.visitors, r.body.visits], [true, 1, 2]);
  r = await call(hit, { headers: { 'x-forwarded-for': '198.51.100.1, 10.0.0.1' } });
  assert.equal(r.body.visitors, 2); assert.equal(r.body.visits, 3);
  r = await call(hit, { headers: { dnt: '1', 'x-forwarded-for': '192.0.2.200' } });
  assert.equal(r.body.counted, false); assert.equal(r.body.visits, 3);
  r = await call(hit, { headers: { 'sec-gpc': '1' } });
  assert.equal(r.body.counted, false);
  assert.equal((await call(hit, { method: 'GET' })).statusCode, 405);
  // a warm instance: the salt and the download counts are not read again
  let n = state.commands;
  r = await call(hit, { headers: { 'x-forwarded-for': '192.0.2.77' } });
  assert.deepEqual([r.body.counted, r.body.visitors, r.body.visits], [true, 3, 4]);
  assert.equal(state.commands - n, 6, 'a new visitor costs 6 Redis commands');
  for (const k of [...state.db.keys()].filter(k => k.startsWith('hit:'))) state.db.delete(k);   // every gate's 30 minutes are up
  n = state.commands;
  r = await call(hit, { headers: { 'x-forwarded-for': '192.0.2.77' } });
  assert.deepEqual([r.body.counted, r.body.visitors, r.body.visits], [true, 3, 5]);
  assert.equal(state.commands - n, 4, 'a returning visitor costs 4');
  n = state.commands;
  r = await call(hit, { headers: { 'x-forwarded-for': '192.0.2.77' } });
  assert.equal(r.body.counted, false);
  assert.equal(state.commands - n, 3, 'a repeat costs 3');

  for (const [k, v] of state.db) assert.ok(!(k + String([...(v instanceof Set ? v : [v])])).includes('203.0.113.7'), 'no IP stored in ' + k);

  // the pepper: same salt and address, a different hash, so the Redis contents alone can't be used to test guesses
  const { visitorHash } = api('_lib.js');
  const req = { headers: { 'x-forwarded-for': '203.0.113.7' } };
  const plain = await visitorHash(req);
  process.env.HASH_PEPPER = 'pepper';
  const peppered = await visitorHash(req);
  assert.notEqual(plain, peppered);
  assert.equal(await visitorHash({ headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Else' } }), peppered, 'user agent not part of the hash');
  delete process.env.HASH_PEPPER;

  // stats: cached GitHub answer, Cache-Control, fallbacks
  assert.equal(state.githubCalls, 1, 'GitHub asked once, then cached');
  n = state.commands;
  r = await call(stats, { method: 'GET' });
  assert.deepEqual([r.headers['cache-control'], r.headers['vercel-cdn-cache-control']], ['no-store', 'max-age=300']);
  assert.deepEqual([r.body.visitors, r.body.visits, r.body.downloads, r.body.release.version], [3, 5, 5160, 'v0.4.0']);
  assert.equal(state.commands - n, 2, 'stats on a warm instance: the two counters only');
  const now = Date.now;
  Date.now = () => now() + 11 * 60e3;   // the 10 minutes are up
  state.github = 'limited'; process.env.GITHUB_TOKEN = 'gh_test';
  r = await call(stats, { method: 'GET' });
  assert.equal(r.body.downloads, 5160, 'stale count kept when GitHub refuses');
  assert.equal(state.githubCalls, 2); assert.equal(state.githubAuth, 'Bearer gh_test');
  r = await call(stats, { method: 'GET' });
  assert.equal(r.body.downloads, 5160);
  assert.equal(state.githubCalls, 2, 'after a failure GitHub is left alone for 10 minutes');
  delete process.env.GITHUB_TOKEN;
  Date.now = now;
  state.redisDown = true;
  r = await call(stats, { method: 'GET' });
  assert.deepEqual([r.body.visitors, r.body.downloads], [null, 5160], 'without Redis the instance still has the counts');
  r = await call(hit);
  assert.deepEqual([r.statusCode, r.body.counted], [200, false]);
  state.redisDown = false; state.github = 'ok';

  // report: validation
  const good = { message: 'The panic key does nothing on Linux', email: 'me@example.org', source: 'app', version: '0.4.0', os: 'Linux', page: 'https://example.org/' };
  const bad = async (body, code, status = 400) => { const x = await call(report, { body }); assert.equal(x.statusCode, status, code); assert.deepEqual(x.body, { ok: false, error: code }); };
  await bad({ ...good, message: 'too short' }, 'invalid-message');
  await bad({ ...good, message: 'x'.repeat(5001) }, 'invalid-message');
  await bad({ ...good, message: 42 }, 'invalid-message');
  await bad({ ...good, email: 'not-an-email' }, 'invalid-email');
  await bad({ ...good, email: 'a@b.co\nBcc: x@y.z' }, 'invalid-email');
  await bad({ ...good, source: 'web' }, 'invalid-field');
  await bad({ ...good, version: 'x'.repeat(65) }, 'invalid-field');
  await bad({ ...good, os: { a: 1 } }, 'invalid-field');
  await bad('{nope', 'bad-json');
  await bad([1], 'bad-json');
  await bad({ ...good, message: 'y'.repeat(40000) }, 'too-big', 413);
  assert.equal((await call(report, { method: 'GET' })).statusCode, 405);
  r = await call(report, { method: 'OPTIONS' });
  assert.equal(r.statusCode, 405, 'no CORS preflight'); assert.equal(r.headers['access-control-allow-origin'], undefined);
  for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx']) {
    r = await call(report, { body: good, headers: { 'content-type': type } });
    assert.deepEqual([r.statusCode, r.body], [415, { ok: false, error: 'unsupported-media-type' }], String(type));
  }
  assert.equal(state.mails.length, 0);

  // honeypot: looks sent, nothing is sent
  r = await call(report, { body: { ...good, website: 'http://spam' } });
  assert.deepEqual(r.body, { ok: true }); assert.equal(state.mails.length, 0);

  // a real send
  r = await call(report, { body: { ...good, message: '  <b>Panic</b> key\r\ndoes nothing on Linux, with a long enough line to be cut in the subject  ' } });
  assert.deepEqual([r.statusCode, r.body], [200, { ok: true }]);
  assert.equal(r.headers['access-control-allow-origin'], undefined);
  let m = state.mails.at(-1);
  assert.deepEqual(m.to, ['to@example.test']);
  assert.equal(m.from, 'SFW Browser <onboarding@resend.dev>');
  assert.equal(m.reply_to, 'me@example.org');
  assert.equal(m.subject, '[SFWB report] ' + '<b>Panic</b> key does nothing on Linux, with a long enough line to be cut in the subject'.slice(0, 60));
  assert.ok(!/[\r\n]/.test(m.subject));
  for (const s of ['Source: app', 'Version: 0.4.0', 'OS: Linux', 'Page: https://example.org/', 'Reply to: me@example.org', '<b>Panic</b> key\ndoes nothing']) assert.ok(m.text.includes(s), s);

  // Resend refuses the first address: one retry to the fallback
  state.resend = 'refuse-first';
  r = await call(report, { body: { ...good, email: '' }, headers: { 'x-forwarded-for': '198.51.100.9' } });
  assert.deepEqual(r.body, { ok: true });
  m = state.mails.at(-1);
  assert.deepEqual(m.to, ['fallback@example.test']); assert.equal(m.reply_to, undefined);
  // Resend refuses the reply_to address: sent once more without it, the address still in the text
  state.resend = 'no-reply-to';
  r = await call(report, { body: good, headers: { 'x-forwarded-for': '198.51.100.9', 'content-type': 'application/json; charset=utf-8' } });
  assert.deepEqual(r.body, { ok: true });
  m = state.mails.at(-1);
  assert.deepEqual(m.to, ['to@example.test']); assert.equal(m.reply_to, undefined); assert.ok(m.text.includes('Reply to: me@example.org'));
  state.resend = 'down';
  r = await call(report, { body: good, headers: { 'x-forwarded-for': '198.51.100.9' } });
  assert.deepEqual([r.statusCode, r.body], [502, { ok: false, error: 'mail-failed' }]);
  state.resend = 'ok';

  // rate limit: 5 an hour per address
  for (let i = 0; i < 4; i++) assert.equal((await call(report, { body: good })).statusCode, 200);   // 1 already sent above
  r = await call(report, { body: good });
  assert.deepEqual([r.statusCode, r.body], [429, { ok: false, error: 'rate-limited' }]);
  assert.equal((await call(report, { body: good, headers: { 'x-forwarded-for': '192.0.2.44' } })).statusCode, 200, 'other addresses unaffected');

  // and 50 a day from everyone together
  const today = `rl:all:${new Date().toISOString().slice(0, 10)}`;
  assert.ok(Number(state.db.get(today)) > 0 && Number(state.db.get(today)) < 50);
  state.db.set(today, 49);
  assert.equal((await call(report, { body: good, headers: { 'x-forwarded-for': '192.0.2.45' } })).statusCode, 200, 'the 50th goes through');
  const sent = state.mails.length;
  r = await call(report, { body: good, headers: { 'x-forwarded-for': '192.0.2.46' } });
  assert.deepEqual([r.statusCode, r.body], [429, { ok: false, error: 'busy' }]);
  assert.equal(state.mails.length, sent);

  // not configured / Redis down
  delete process.env.RESEND_API_KEY;
  await bad(good, 'mail-not-configured', 503);
  process.env.RESEND_API_KEY = 're_test';
  // Redis down or over its quota: the report goes out without the rate limit; the honeypot and size limit still hold
  for (const mode of ['redisDown', 'redisQuota']) {
    state[mode] = true;
    const before = state.mails.length;
    r = await call(report, { body: good, headers: { 'x-forwarded-for': '192.0.2.46' } });   // rate-limited while Redis worked
    assert.deepEqual([r.statusCode, r.body, state.mails.length], [200, { ok: true }, before + 1], mode);
    r = await call(report, { body: { ...good, website: 'x' } });
    assert.deepEqual([r.body, state.mails.length], [{ ok: true }, before + 1], mode + ': honeypot');
    await bad({ ...good, message: 'y'.repeat(40000) }, 'too-big', 413);
    state[mode] = false;
  }

  console.log('site api: all checks passed');
})().catch(e => { console.error(e); process.exit(1); });

module.exports = { fakes };
