// POST /api/hit: counts one visit (the site calls it once per tab session) and returns the totals.
// Unique visitors are counted with a daily salted hash of IP + user agent; no cookie is set and no IP is stored.
// Do Not Track and Global Privacy Control are honoured: nothing is counted, the totals still come back.
const { redis, visitorHash, stats, send } = require('./_lib');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'POST' });
  const optOut = req.headers.dnt === '1' || req.headers['sec-gpc'] === '1';
  let counted = false;
  if (!optOut) try {
    const set = `seen:${new Date().toISOString().slice(0, 10)}`;
    const [isNew] = await redis(['SADD', set, await visitorHash(req)], ['EXPIRE', set, '172800'], ['INCR', 'visits']);
    if (isNew === 1) await redis(['INCR', 'visitors']);
    counted = true;
  } catch { /* Redis down: still answer with whatever stats can be read */ }
  send(res, 200, { ok: true, counted, ...(await stats()) }, { 'Cache-Control': 'no-store' });
};
