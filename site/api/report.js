// POST /api/report: a problem report from the site or the apps, sent as an email through Resend.
// Body (JSON): { message (10..5000 chars), email?, source: "site" | "app", version?, os?, page?, website (honeypot, must be empty) }
// Answers { ok: true } or { ok: false, error } with one of the fixed error codes below; nothing from the request is echoed.
// No CORS: the site posts from its own origin and the apps from native code, so other sites' pages can't send through it.
// Env: RESEND_API_KEY, REPORT_TO, REPORT_TO_FALLBACK (tried once if Resend refuses REPORT_TO), REPORT_FROM (optional).
const { redis, visitorHash, readJSON, send } = require('./_lib');

const MAX_BYTES = 32 * 1024, PER_HOUR = 5, PER_DAY_ALL = 50;
const EMAIL = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]{2,}$/;
const oneLine = s => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

/** The cleaned report, or an error code. */
function validate(b) {
  if (typeof b.website === 'string' ? b.website !== '' : b.website != null) return 'spam';
  if (typeof b.message !== 'string') return 'invalid-message';
  const message = b.message.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (message.length < 10 || message.length > 5000) return 'invalid-message';
  const opt = (v, max) => (v == null ? '' : typeof v === 'string' && v.length <= max ? oneLine(v) : null);
  const email = opt(b.email, 254), version = opt(b.version, 64), os = opt(b.os, 100), page = opt(b.page, 1000);
  if (email === null || (email && !EMAIL.test(email))) return 'invalid-email';
  if (version === null || os === null || page === null) return 'invalid-field';
  const source = b.source == null ? 'site' : b.source;
  if (source !== 'site' && source !== 'app') return 'invalid-field';
  return { message, email, source, version, os, page };
}

/** One send; { ok, status, why } where why is Resend's reason (no secrets in it). */
async function mail(to, r, ua, withReplyTo) {
  const text = [`Source: ${r.source}`, `Version: ${r.version || '-'}`, `OS: ${r.os || '-'}`, `Page: ${r.page || '-'}`,
    `Reply to: ${r.email || '-'}`, `User agent: ${oneLine(String(ua || '-')).slice(0, 300)}`, `Received: ${new Date().toISOString()}`,
    '', r.message].join('\n');
  const m = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.REPORT_FROM || 'SFW Browser <onboarding@resend.dev>',
      to: [to],
      subject: '[SFWB report] ' + oneLine(r.message).slice(0, 60),
      text,
      ...(withReplyTo && r.email && { reply_to: r.email }),
    }),
  });
  return { ok: m.ok, status: m.status, why: m.ok ? '' : (await m.text().catch(() => '')).slice(0, 300) };
}

module.exports = async (req, res) => {
  const reply = (status, body) => send(res, status, body, { 'Cache-Control': 'no-store' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'POST', 'Cache-Control': 'no-store' });
  // Only JSON: a form or text/plain post (which a browser sends cross-site without asking) is refused before anything else.
  if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') return reply(415, { ok: false, error: 'unsupported-media-type' });

  const body = readJSON(req, MAX_BYTES);
  if (body === 'too-big') return reply(413, { ok: false, error: 'too-big' });
  if (!body) return reply(400, { ok: false, error: 'bad-json' });
  const r = validate(body);
  if (r === 'spam') return reply(200, { ok: true });   // the honeypot was filled: pretend it went through
  if (typeof r === 'string') return reply(400, { ok: false, error: r });

  const to = process.env.REPORT_TO || process.env.REPORT_TO_FALLBACK, fallback = process.env.REPORT_TO_FALLBACK;
  if (!process.env.RESEND_API_KEY || !to) return reply(503, { ok: false, error: 'mail-not-configured' });

  try {
    const key = `rl:${await visitorHash(req)}`;
    const [, n] = await redis(['SET', key, '0', 'EX', '3600', 'NX'], ['INCR', key]);
    if (n > PER_HOUR) return reply(429, { ok: false, error: 'rate-limited' });
    // and a cap for everyone together, so a flood from many addresses can't run up the mail quota
    const all = `rl:all:${new Date().toISOString().slice(0, 10)}`;
    const [total] = await redis(['INCR', all], ['EXPIRE', all, '172800']);
    if (total > PER_DAY_ALL) return reply(429, { ok: false, error: 'busy' });
  } catch {
    // Redis down or over its quota: the report still goes out, without the rate limit. The honeypot, size and field checks above still apply.
  }

  try {
    const ua = req.headers['user-agent'];
    let withReplyTo = true, m = await mail(to, r, ua, withReplyTo);
    // Resend refused the reporter's address as reply_to: send without it once (the address is in the body too).
    if (r.email && (m.status === 400 || m.status === 422) && /reply_?to/i.test(m.why)) m = await mail(to, r, ua, withReplyTo = false);
    // Resend without a verified domain only delivers to the account's own address: try that one once.
    if ((m.status === 400 || m.status === 403 || m.status === 422) && fallback && fallback !== to) m = await mail(fallback, r, ua, withReplyTo);
    if (!m.ok) {
      console.error('report mail failed', m.status, m.why);   // Resend's reason, no secrets
      return reply(502, { ok: false, error: 'mail-failed' });
    }
  } catch {
    return reply(502, { ok: false, error: 'mail-failed' });
  }
  reply(200, { ok: true });
};
