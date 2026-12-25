#!/usr/bin/env node
// Writes what search engines need from the English pages in site/: a Turkish copy of each under site/tr/ (the texts are the
// data-tr attributes the language button uses) and sitemap.xml. Run it after every change to a page, before deploying.
// With --check it only says whether they are up to date.
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const SITE = path.join(__dirname, '../site'), HOST = 'https://sfwbrowser.vercel.app/', check = process.argv.includes('--check');
const pages = ['index', 'how-it-hides', 'features', 'download', 'privacy', 'changelog', 'transparent-browser', 'boss-key'].map(n => n + '.html');
const englishOnly = ['alternatives.html'];
const urlOf = (p, tr) => HOST + (tr ? 'tr/' : '') + (p === 'index.html' ? '' : p);
const decode = s => s.replace(/&(quot|lt|gt|#39|amp);/g, (_, e) => ({ quot: '"', lt: '<', gt: '>', '#39': "'", amp: '&' })[e]);
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/gi;
const attr = (attrs, name) => attrs.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const drop = attrs => attrs.replace(/\sdata-tr(?:-html|-aria|-content)?="[^"]*"/g, '');

function turkish(html, page) {
  let out = '', at = 0;
  TAG.lastIndex = 0;
  for (let m; (m = TAG.exec(html));) {
    const [all, close, name, attrs] = m;
    if (!name || close) continue;
    let a = drop(attrs);
    const aria = attr(attrs, 'data-tr-aria'), content = attr(attrs, 'data-tr-content'), text = attr(attrs, 'data-tr-html') ?? attr(attrs, 'data-tr');
    if (aria) a = a.replace(/\saria-label="[^"]*"/, ` aria-label="${aria}"`);
    if (content) a = a.replace(/\scontent="[^"]*"/, ` content="${content}"`);
    if (a === attrs) continue;
    out += html.slice(at, m.index) + `<${name}${a}>`;
    at = TAG.lastIndex;
    if (text === undefined) continue;
    let depth = 1, end;   // to its own closing tag
    const same = new RegExp(`<(/?)${name}(?=[\\s>])(?:"[^"]*"|[^">])*>`, 'gi');
    same.lastIndex = at;
    while (depth && (end = same.exec(html))) depth += end[1] ? -1 : 1;
    if (depth) throw new Error(`${page}: <${name}> isn't closed`);
    if (/\sdata-tr/.test(html.slice(at, end.index))) throw new Error(`${page}: a translated text inside another: ${html.slice(at, at + 60)}`);
    out += decode(text);
    at = TAG.lastIndex = end.index;
  }
  out += html.slice(at);
  const put = (from, to) => { if (!out.includes(from)) throw new Error(`${page}: no ${from}`); out = out.replace(from, to); };
  put('<html lang="en">', '<html lang="tr">');
  put('<meta charset="utf-8">', '<meta charset="utf-8">\n<!-- Written by scripts/site-build.js from ../' + page + ': change that one. -->\n<base href="/">');
  put(`<link rel="canonical" href="${urlOf(page)}">`, `<link rel="canonical" href="${urlOf(page, true)}">`);
  put(`<meta property="og:url" content="${urlOf(page)}">`, `<meta property="og:url" content="${urlOf(page, true)}">\n<meta property="og:locale" content="tr_TR">`);
  return out.replace(/href="\.\/"/g, 'href="tr/"').replace(/href="([\w-]+\.html)"/g, (x, p) => pages.includes(p) ? `href="tr/${p}"` : x).replace(/href="(#[\w-]+)"/g, `href="tr/${page === 'index.html' ? '' : page}$1"`);
}
const day = p => { try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', p], { cwd: SITE, encoding: 'utf8' }).trim(); } catch { return ''; } };
const files = Object.fromEntries(pages.map(p => ['tr/' + p, turkish(fs.readFileSync(path.join(SITE, p), 'utf8'), p)]));
const old = f => { try { return fs.readFileSync(path.join(SITE, f), 'utf8'); } catch { return null; } };
if (check) {
  const stale = Object.keys(files).filter(f => files[f] !== old(f));
  if (stale.length) { console.error('run node scripts/site-build.js: ' + stale.join(', ')); process.exit(1); }
  console.log('up to date');
} else {
  const today = new Date().toISOString().slice(0, 10), changed = p => execFileSync('git', ['status', '--porcelain', '--', p], { cwd: SITE, encoding: 'utf8' }).trim();
  files['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${pages.flatMap(p => [false, true].map(tr => `  <url><loc>${urlOf(p, tr)}</loc><lastmod>${changed(p) ? today : day(p) || today}</lastmod>${[['en', false], ['tr', true], ['x-default', false]].map(([l, t]) => `<xhtml:link rel="alternate" hreflang="${l}" href="${urlOf(p, t)}"/>`).join('')}</url>`)).concat(englishOnly.map(p => `  <url><loc>${urlOf(p)}</loc><lastmod>${changed(p) ? today : day(p) || today}</lastmod></url>`)).join('\n')}
</urlset>
`;
  fs.mkdirSync(path.join(SITE, 'tr'), { recursive: true });
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(SITE, f), text);
  console.log(Object.keys(files).join('\n'));
}
