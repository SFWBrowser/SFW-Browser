// "Report a problem": the footer link opens this dialog; without script it opens the GitHub issue form instead.
// Its text uses the same data-tr markup as the pages, so it is added before the language switch collects them.
document.body.insertAdjacentHTML('beforeend', `
<dialog id="report" aria-labelledby="rp-title">
  <form class="rp">
    <h2 id="rp-title" data-tr="Sorun bildir">Report a problem</h2>
    <button class="rp-x" type="button" data-close aria-label="Close" data-tr-aria="Kapat"><span aria-hidden="true">×</span></button>
    <div data-view="form">
      <label for="rp-msg" data-tr="Ne oldu?">What went wrong?</label>
      <textarea id="rp-msg" autofocus required minlength="10" maxlength="5000" rows="6" aria-describedby="rp-msg-hint"></textarea>
      <p class="hint" id="rp-msg-hint" data-tr="En az 10 karakter. Ne yaptığınızı ve ne olduğunu yazın.">At least 10 characters. Say what you did and what happened.</p>
      <label for="rp-email" data-tr="E-posta (isteğe bağlı)">Email (optional)</label>
      <input id="rp-email" type="email" maxlength="254" autocomplete="email" aria-describedby="rp-email-hint">
      <p class="hint" id="rp-email-hint" data-tr="Yalnızca size yanıt vermek için. Hiçbir yerde yayımlanmaz.">Only used to reply to you. Never published.</p>
      <label class="check"><input type="checkbox" id="rp-page" checked> <span data-tr="Bu sayfanın adresini ekle">Include this page address</span></label>
      <div class="hp" aria-hidden="true"><label>Website <input id="rp-website" tabindex="-1" autocomplete="off"></label></div>
      <div class="cta"><button class="btn primary" type="submit" data-tr="Gönder">Send</button><button class="btn" type="button" data-close data-tr="Vazgeç">Cancel</button></div>
    </div>
    <div data-view="sent" hidden>
      <p class="rp-msg" tabindex="-1" data-tr="Gönderildi. Teşekkürler, okuyacağız.">Sent. Thank you, we'll read it.</p>
      <div class="cta"><button class="btn primary" type="button" data-close data-tr="Tamam">Okay</button><a class="btn rp-gh" target="_blank" rel="noopener" data-tr="GitHub'a da bildir">Report on GitHub too</a></div>
    </div>
    <div data-view="failed" hidden>
      <p class="rp-msg" tabindex="-1"><span class="rp-why" data-why="mail" data-tr="Bildirim e-postayla gönderilemedi.">The report couldn't be sent by mail.</span><span class="rp-why" data-why="rate" data-tr="Bu ağdan son bir saatte çok fazla bildirim geldi.">Too many reports came from this network in the last hour.</span> <span data-tr="GitHub'da bildirebilirsiniz; metniniz hazır.">You can report it on GitHub instead; your text is filled in.</span></p>
      <div class="cta"><a class="btn primary rp-gh" target="_blank" rel="noopener" data-tr="GitHub'da bildir">Report on GitHub</a><button class="btn" type="button" data-close data-tr="Kapat">Close</button></div>
    </div>
  </form>
</dialog>`);

// Language: English by default, Turkish for Turkish browsers or when picked. Text lives in data-tr / data-tr-html.
const els = [...document.querySelectorAll('[data-tr],[data-tr-html]')];
for (const e of els) e.dataset.en = e.innerHTML;
const arias = [...document.querySelectorAll('[data-tr-aria]')];
for (const e of arias) e.dataset.enAria = e.ariaLabel;
function setLang(l) {
  for (const e of els) e.innerHTML = l === 'tr' ? (e.dataset.trHtml ?? e.dataset.tr) : e.dataset.en;
  document.documentElement.lang = l;
  document.getElementById('lang').textContent = l === 'tr' ? 'EN' : 'TR';
  localStorage.lang = l;
  for (const e of arias) e.ariaLabel = l === 'tr' ? e.dataset.trAria : e.dataset.enAria;
  showOS();
  showStats();
}
document.getElementById('lang').onclick = () => setLang(document.documentElement.lang === 'tr' ? 'en' : 'tr');

// The visitor's system, for the hero button and the highlighted card. Each page has only some of these, so lookups are guarded.
const ua = navigator.userAgent;
const OS = /Windows/.test(ua) ? 'win' : /Mac OS X|Macintosh/.test(ua) && !/iPhone|iPad/.test(ua) ? 'mac' : /Linux|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : null;
const NAMES = { mac: 'macOS', win: 'Windows', linux: 'Linux' };
function showOS() {
  const n = document.querySelector('.os-name');
  if (n) n.textContent = OS ? (document.documentElement.lang === 'tr' ? `· ${NAMES[OS]}` : `for ${NAMES[OS]}`) : '';
}
if (OS) document.querySelector(`.os[data-os="${OS}"]`)?.classList.add('mine');

// Download links come from the newest GitHub release; until it answers (or if it can't), they open the release page.
// Only pages that show a version or a download link ask.
const PICK = { mac: a => /macos.*\.zip$/i.test(a.name), win: a => /\.exe$/i.test(a.name), linux: a => /\.appimage$/i.test(a.name) };
if (document.querySelector('.ver, .os, #hero-dl')) fetch('https://api.github.com/repos/SFWBrowser/SFW-Browser/releases/latest')
  .then(r => r.ok ? r.json() : Promise.reject(r.status))
  .then(rel => {
    for (const v of document.querySelectorAll('.ver')) v.textContent = rel.tag_name;
    for (const [os, ok] of Object.entries(PICK)) {
      const a = rel.assets.find(ok);
      if (!a) continue;
      const card = document.querySelector(`.os[data-os="${os}"]`);
      if (card) {
        card.href = a.browser_download_url;
        card.querySelector('.file').textContent = `${a.name} · ${(a.size / 1048576).toFixed(0)} MB`;
      }
      const hero = document.getElementById('hero-dl');
      if (hero && os === OS) hero.href = a.browser_download_url;
    }
  })
  .catch(() => {});

// Visits and downloads. One visit is counted per tab session, never with Do Not Track or Global Privacy Control on.
// The site works the same if the counter can't be reached: the numbers just stay hidden.
const counts = {};
function showStats(animate) {
  const fmt = new Intl.NumberFormat(document.documentElement.lang === 'tr' ? 'tr-TR' : 'en-US');
  for (const b of document.querySelectorAll('[data-stat]')) {
    const n = counts[b.dataset.stat];
    b.closest('[data-stat-item]').hidden = !n;   // nothing to show yet (or 0) reads better as nothing
    if (!n) continue;
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { b.textContent = fmt.format(n); continue; }
    const t0 = performance.now();
    const step = t => { const k = Math.min(1, (t - t0) / 900); b.textContent = fmt.format(Math.round(n * (1 - (1 - k) ** 3))); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  for (const s of document.querySelectorAll('.stats')) s.hidden = !s.querySelector('[data-stat-item]:not([hidden])');
}
const quiet = navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true;
const ask = !sessionStorage.sfwbVisit && !quiet ? fetch('/api/hit', { method: 'POST' }).then(r => (r.ok && (sessionStorage.sfwbVisit = 1), r))
  : document.querySelector('[data-stat]') ? fetch('/api/stats') : null;
ask?.then(r => r.ok ? r.json() : Promise.reject(r.status))
  .then(d => { Object.assign(counts, { downloads: d.downloads, visitors: d.visitors }, d.platforms); showStats(true); })
  .catch(() => {});

// The report dialog.
const dlg = document.getElementById('report'), form = dlg.querySelector('form');
const field = id => document.getElementById(id);
let opener = null;
function view(name) {
  for (const v of dlg.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== name;
  if (name !== 'form') dlg.querySelector(`[data-view="${name}"] .rp-msg`).focus();
}
/** The GitHub issue form, filled in with the same report. Long reports are cut so the address stays under ~7000 characters. */
function githubURL() {
  const msg = field('rp-msg').value.trim(), page = field('rp-page').checked ? location.href : '';
  const p = { template: 'problem.yml', title: [...msg.replace(/\s+/g, ' ')].slice(0, 60).join(''), what: msg + (page ? `\n\nPage: ${page}` : ''),
    version: '', os: OS ? NAMES[OS] : navigator.platform, source: 'site' };
  const make = () => 'https://github.com/SFWBrowser/SFW-Browser/issues/new?' + Object.entries(p).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  let url = make();
  // cut by code point: half an emoji would make encodeURIComponent throw
  while (url.length > 7000) { p.what = [...p.what].slice(0, -100).join(''); url = make(); }
  return url;
}
for (const a of document.querySelectorAll('[data-report]')) {
  a.setAttribute('aria-haspopup', 'dialog');
  a.addEventListener('click', e => {
    e.preventDefault();
    opener = a;
    view('form');
    dlg.showModal();
  });
}
dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
dlg.addEventListener('close', () => {
  if (!dlg.querySelector('[data-view="form"]').hidden) return opener?.focus();
  form.reset();   // a finished report starts fresh next time
  opener?.focus();
});
form.addEventListener('submit', async e => {
  e.preventDefault();
  const msg = field('rp-msg'), send = form.querySelector('[type=submit]');
  if (msg.value.trim().length < 10) { msg.ariaInvalid = 'true'; field('rp-msg-hint').classList.add('bad'); return msg.focus(); }
  msg.ariaInvalid = null; field('rp-msg-hint').classList.remove('bad');
  for (const a of dlg.querySelectorAll('.rp-gh')) a.href = githubURL();
  send.disabled = true; send.ariaBusy = 'true';
  let error = 'network';
  try {
    const r = await fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      message: msg.value, email: field('rp-email').value.trim(), source: 'site', version: '', os: OS ? NAMES[OS] : navigator.platform,
      page: field('rp-page').checked ? location.href : '', website: field('rp-website').value }) });
    const d = await r.json().catch(() => ({}));
    error = d.ok ? null : d.error || 'network';
  } catch {}
  send.disabled = false; send.ariaBusy = null;
  for (const w of dlg.querySelectorAll('.rp-why')) w.hidden = w.dataset.why !== (error === 'rate-limited' ? 'rate' : 'mail');
  view(error ? 'failed' : 'sent');
});

setLang(localStorage.lang || (navigator.language.startsWith('tr') ? 'tr' : 'en'));
