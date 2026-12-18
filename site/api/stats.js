// GET /api/stats: { visitors, visits, downloads, platforms: { mac, win, linux } }. A part that can't be read is null.
const { stats, send } = require('./_lib');

module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'GET' });
  // Vercel's CDN keeps it 5 minutes (that header is for Vercel only and takes priority there); browsers don't keep it.
  send(res, 200, { ok: true, ...(await stats()) }, { 'Cache-Control': 'no-store', 'Vercel-CDN-Cache-Control': 'max-age=300' });
};
