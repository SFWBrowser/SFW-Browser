// SFW Browser "fill window" mode: the page's own fullscreen (and the browser toggle) fills the window instead of the screen.
// The player element itself is enlarged, so its controls and subtitle overlay come along; everything else is hidden.
(() => {
  if (window.__sfwbFill) return;
  const FILL = '__sfwb_fill', ON = '__sfwb_on';
  let filled = null;
  const css = `
    html.${ON}, html.${ON} body, html.__sfwb_page, html.__sfwb_page body { overflow: hidden !important; }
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
    video.__sfwb_grow, video.__sfwb_cover { object-fit: contain !important; object-position: center !important; }
    /* A player that places its video with position:absolute: height:auto would give the video's own aspect
       (top-aligned, cut off in a wide window), so it covers its box instead and object-fit centres the picture. */
    .__sfwb_cover { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important;
      max-width: none !important; max-height: none !important; margin: 0 !important; transform: none !important; }
    .__sfwb_rel { position: relative !important; }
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
    // The whole page asked for fullscreen (YouTube does): the window already is its "screen", so only report it;
    // the site lays itself out from fullscreenElement and the fullscreenchange event.
    if (el === document.documentElement || el === document.body) {
      document.documentElement.classList.add('__sfwb_page');
      if (window.parent !== window) window.parent.postMessage({ __sfwb: 'fill', on: true }, '*');
      fire(el);
      return;
    }
    el.classList.add(FILL);
    const v = el.tagName === 'VIDEO' || el.tagName === 'IFRAME' ? null : biggestVideo(el);
    if (v) for (let n = v; n && n !== el; n = n.parentElement) {
      const abs = /^(absolute|fixed)$/.test(getComputedStyle(n).position);
      n.classList.add(abs ? '__sfwb_cover' : '__sfwb_grow');
      n.parentElement.classList.add('__sfwb_flex');
      if (abs && n.parentElement !== el) n.parentElement.classList.add('__sfwb_rel');
    }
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
    document.documentElement.classList.remove('__sfwb_page');
    if (el.tagName === 'IFRAME') el.contentWindow?.postMessage({ __sfwb: 'exit' }, '*');
    for (const c of ['__sfwb_anc', '__sfwb_flex', '__sfwb_grow', '__sfwb_cover', '__sfwb_rel']) document.querySelectorAll('.' + c).forEach(a => a.classList.remove(c));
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

  // The player box: the outermost ancestor that is still about the video's size (holds controls and subtitles), and not
  // the page's column: that one has the video's title or description under it.
  function playerBox(v) {
    const r = v.getBoundingClientRect(), area = Math.max(1, r.width * r.height);
    let el = v;
    for (let p = v.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const q = p.getBoundingClientRect();
      if (q.width * q.height > area * 1.6) break;
      if ([...p.querySelectorAll('h1, h2, h3, h4, h5, h6, p')].some(t => t.textContent.trim() && t.getClientRects().length && t.getBoundingClientRect().top >= r.bottom - 1)) break;
      el = p;
    }
    return el;
  }
  const FS_BUTTONS = '.ytp-fullscreen-button, .art-control-fullscreen, .vjs-fullscreen-control, .plyr__control[data-plyr="fullscreen"], '
    + '.jw-icon-fullscreen, [data-uia="control-fullscreen-enter"], button[aria-label*="full screen" i], button[aria-label*="fullscreen" i], '
    + 'button[title*="full screen" i], button[title*="fullscreen" i]';
  function fullscreenButton(v) {
    for (let n = v.parentElement, i = 0; n && n !== document.body && i < 8; n = n.parentElement, i++) {
      const b = [...n.querySelectorAll(FS_BUTTONS)].find(b => b.getClientRects().length && !/exit|çık/i.test(b.getAttribute('aria-label') || b.title || ''));
      if (b) return b;
    }
    return null;
  }
  function biggestVideo(root = document) {
    let best = null, size = 0;
    for (const v of root.querySelectorAll('video')) {
      const r = v.getBoundingClientRect(), s = r.width * r.height;
      if (s > size) { best = v; size = s; }
    }
    return best;
  }

  // When this frame last asked the frames below to toggle: their answer may fill without a click of their own.
  let asked = 0;
  // the browser's own toggle: fill the biggest video here, or ask the frames below to.
  window.__sfwbToggle = () => {
    if (filled) { unfill(); return; }
    const v = biggestVideo();
    if (v) {
      // The player's own fullscreen button first: the site then asks for fullscreen on the element it lays out for it
      // (YouTube the whole page, others their player box) and switches its own controls. Our own fill is the fallback.
      const btn = fullscreenButton(v);
      if (btn) { btn.click(); if (filled) return; }
      fill(playerBox(v));
      return;
    }
    asked = Date.now();
    for (const f of document.querySelectorAll('iframe')) f.contentWindow?.postMessage({ __sfwb: 'toggle' }, '*');
  };

  // A frame below filled itself: fill the <iframe> that holds it here, and pass it up. Only after a click or key press
  // (a click in a frame activates every frame above it too), or right after this frame asked for the toggle: an ad
  // frame can't take over the window on its own. Toggle and exit come only from the frame above.
  const gesture = () => navigator.userActivation ? navigator.userActivation.isActive : true;
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || !m.__sfwb) return;
    if (m.__sfwb === 'toggle' || m.__sfwb === 'exit') {
      if (e.source !== window.parent || window.parent === window) return;
      if (m.__sfwb === 'toggle') window.__sfwbToggle(); else unfill();
      return;
    }
    if (m.__sfwb !== 'fill') return;
    const frame = [...document.querySelectorAll('iframe')].find(f => f.contentWindow === e.source);
    if (!frame) return;
    if (m.on && !gesture() && Date.now() - asked > 3000) return;
    if (m.on) fill(frame); else if (filled === frame) unfill();
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filled) { unfill(); e.stopPropagation(); } }, true);
  window.__sfwbFill = { fill, unfill, playerBox };
})();
