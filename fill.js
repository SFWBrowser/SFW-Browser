// SFW Browser "fill window" mode: the page's own fullscreen (and the browser toggle) fills the window instead of the screen.
// The player element itself is enlarged, so its controls and subtitle overlay come along; everything else is hidden.
(() => {
  if (window.__sfwbFill) return;
  const FILL = '__sfwb_fill', ON = '__sfwb_on';
  let filled = null;
  const css = `
    html.${ON}, html.${ON} body { overflow: hidden !important; }
    html.${ON} body * { visibility: hidden !important; }
    html.${ON} .${FILL}, html.${ON} .${FILL} * { visibility: visible !important; }
    .${FILL} { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important;
      max-width: none !important; max-height: none !important; min-width: 0 !important; min-height: 0 !important;
      margin: 0 !important; padding: 0 !important; border: 0 !important; border-radius: 0 !important;
      transform: none !important; z-index: 2147483647 !important; background: #000 !important; }
    video.${FILL} { width: 100% !important; height: 100% !important; object-fit: contain !important; }
    /* From the player box down to the video: a column, so the video takes the room the player's own bars leave. */
    .__sfwb_flex { display: flex !important; flex-direction: column !important; }
    .__sfwb_grow { flex: 1 1 0 !important; min-height: 0 !important; width: 100% !important; height: auto !important;
      max-width: none !important; max-height: none !important; }
    video.__sfwb_grow { object-fit: contain !important; }
    html.${ON} .__sfwb_anc { transform: none !important; filter: none !important; contain: none !important;
      perspective: none !important; will-change: auto !important; }`;
  const addStyle = () => {
    if (document.getElementById('__sfwb_style')) return;
    const s = document.createElement('style'); s.id = '__sfwb_style'; s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  };

  const fire = (el) => {
    for (const t of ['fullscreenchange', 'webkitfullscreenchange']) {
      (el || document).dispatchEvent(new Event(t, { bubbles: true }));
    }
  };
  function fill(el) {
    unfill(true);
    addStyle();
    filled = el;
    el.classList.add(FILL);
    const v = el.tagName === 'VIDEO' || el.tagName === 'IFRAME' ? null : biggestVideo(el);
    if (v) for (let n = v; n && n !== el; n = n.parentElement) { n.classList.add('__sfwb_grow'); n.parentElement.classList.add('__sfwb_flex'); }
    // Ancestors with transform/filter/contain would trap position:fixed inside them.
    for (let a = el.parentElement; a; a = a.parentElement) a.classList.add('__sfwb_anc');
    document.documentElement.classList.add(ON);
    if (window.parent !== window) window.parent.postMessage({ __sfwb: 'fill', on: true }, '*');
    fire(el);
  }
  function unfill(silent) {
    if (!filled) return;
    const el = filled; filled = null;
    el.classList.remove(FILL);
    if (el.tagName === 'IFRAME') el.contentWindow?.postMessage({ __sfwb: 'exit' }, '*');
    for (const c of ['__sfwb_anc', '__sfwb_flex', '__sfwb_grow']) document.querySelectorAll('.' + c).forEach(a => a.classList.remove(c));
    document.documentElement.classList.remove(ON);
    if (window.parent !== window) window.parent.postMessage({ __sfwb: 'fill', on: false }, '*');
    if (!silent) fire(el);
  }

  // Fullscreen API: report the filled element as the fullscreen one, so players switch their own UI.
  const P = Element.prototype, D = Document.prototype;
  const request = function () { fill(this); return Promise.resolve(); };
  const exit = function () { unfill(); return Promise.resolve(); };
  P.requestFullscreen = request; P.webkitRequestFullscreen = request; P.webkitRequestFullScreen = request;
  D.exitFullscreen = exit; D.webkitExitFullscreen = exit; D.webkitCancelFullScreen = exit;
  for (const k of ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement']) {
    Object.defineProperty(D, k, { configurable: true, get: () => filled });
  }
  for (const k of ['fullscreenEnabled', 'webkitFullscreenEnabled']) Object.defineProperty(D, k, { configurable: true, get: () => true });
  for (const k of ['fullscreen', 'webkitIsFullScreen']) Object.defineProperty(D, k, { configurable: true, get: () => !!filled });
  // iOS-style video-only fullscreen: route to the player box too.
  HTMLVideoElement.prototype.webkitEnterFullscreen = function () { fill(playerBox(this)); };
  HTMLVideoElement.prototype.webkitExitFullscreen = () => unfill();

  // The player box: the outermost ancestor that is still about the video's size (holds controls and subtitles).
  function playerBox(v) {
    const r = v.getBoundingClientRect(), area = Math.max(1, r.width * r.height);
    let el = v;
    for (let p = v.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const q = p.getBoundingClientRect();
      if (q.width * q.height > area * 1.6) break;
      el = p;
    }
    return el;
  }
  function biggestVideo(root = document) {
    let best = null, size = 0;
    for (const v of root.querySelectorAll('video')) {
      const r = v.getBoundingClientRect(), s = r.width * r.height;
      if (s > size) { best = v; size = s; }
    }
    return best;
  }

  // the browser's own toggle: fill the biggest video here, or ask the frames below to.
  window.__sfwbToggle = () => {
    if (filled) { unfill(); return; }
    const v = biggestVideo();
    if (v) { fill(playerBox(v)); return; }
    for (const f of document.querySelectorAll('iframe')) f.contentWindow?.postMessage({ __sfwb: 'toggle' }, '*');
  };

  // A frame below filled itself: fill the <iframe> that holds it here, and pass it up.
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || !m.__sfwb) return;
    if (m.__sfwb === 'toggle') { window.__sfwbToggle(); return; }
    if (m.__sfwb === 'exit') { unfill(); return; }
    if (m.__sfwb !== 'fill') return;
    const frame = [...document.querySelectorAll('iframe')].find(f => f.contentWindow === e.source);
    if (!frame) return;
    if (m.on) fill(frame); else if (filled === frame) unfill();
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filled) { unfill(); e.stopPropagation(); } }, true);
  window.__sfwbFill = { fill, unfill, playerBox };
})();
