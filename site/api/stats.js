// GET /api/stats: { visitors, visits, downloads, platforms: { mac, win, linux } }. A part that can't be read is null.
const { stats, send } = require('./_lib');

module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'GET' });
  send(res, 200, { ok: true, ...(await stats()) }, { 'Cache-Control': 'public, s-maxage=300' });
};
