// Language: English by default, Turkish for Turkish browsers or when picked. Text lives in data-tr / data-tr-html.
const els = [...document.querySelectorAll('[data-tr],[data-tr-html]')];
for (const e of els) e.dataset.en = e.innerHTML;
function setLang(l) {
  for (const e of els) e.innerHTML = l === 'tr' ? (e.dataset.trHtml ?? e.dataset.tr) : e.dataset.en;
  document.documentElement.lang = l;
  document.getElementById('lang').textContent = l === 'tr' ? 'EN' : 'TR';
  localStorage.lang = l;
  showOS();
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

setLang(localStorage.lang || (navigator.language.startsWith('tr') ? 'tr' : 'en'));
