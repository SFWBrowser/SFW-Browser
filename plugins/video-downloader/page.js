// Video Downloader (plugins/video-downloader): a "Download video" button in the top-right corner of the video under the
// pointer, while it plays or has played, and for a few seconds when a video with sound starts. Its menu lists the qualities the browser finds for the page (yt-dlp, run by the
// browser) and saves the one picked. A protected (DRM) video only gets a short note: nothing tries to get around it.
// Runs in every frame, in a script world of the browser's own (the page can't see or call it), and only while the plugin
// is on. The button sits in a closed shadow root made here, out of the page's reach. The host answers
// webkit.messageHandlers.sfwbVideo; it takes the page's address from the frame itself, never from this script:
//   { op: 'probe', src }       -> { token, options: [{ key, label }] } | { protected: true } | { error }
//   { op: 'get', token, key }  -> { ok: true } | { error }
// and { off: true } to either once the plugin is turned off: the button goes. Turned on, the browser runs this in the
// pages already open too; where it ran before, it comes back.
(() => {
  // __sfwbVideoHost: the desktop app's, for a page opened before the plugin was turned on.
  const handler = () => window.webkit?.messageHandlers?.sfwbVideo || window.__sfwbVideoHost;
  if (!handler()) return;
  if (window.__sfwbVideo) return window.__sfwbVideo.on();
  const PROTECTED = "This video is protected and can't be saved.";
  const locked = new WeakSet();   // videos that asked for decryption keys (Encrypted Media Extensions)
  for (const t of ['encrypted', 'webkitneedkey']) addEventListener(t, e => locked.add(e.target), true);
  const isLocked = v => locked.has(v) || !!v.mediaKeys || !!v.webkitKeys;
  const ask = m => Promise.resolve(handler().postMessage(m)).then(r => r || {}, e => ({ error: String(e?.message || e) }));

  let host = null, root, btn, menu, video = null, hideTimer = 0, open = false, off = false, run = 0;
  function build() {
    host = document.createElement('sfwb-video');
    root = host.attachShadow({ mode: 'closed' });
    // Not a <style>: a page's Content-Security-Policy may forbid those, and the button would come out bare.
    const css = new CSSStyleSheet();
    css.replaceSync(`
      :host { all: initial; position: fixed; z-index: 2147483647; width: 0; height: 0; }
      button { font: 13px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; color: #fff; border: 0; cursor: pointer; }
      #b { position: absolute; right: 0; top: 0; width: 34px; height: 34px; border-radius: 17px; display: grid; place-items: center;
        background: rgba(18, 18, 18, .72); box-shadow: 0 1px 4px rgba(0, 0, 0, .4); transition: background .15s, opacity .15s; }
      #b:hover, #b[aria-expanded=true] { background: rgba(18, 18, 18, .92); }
      #b:focus-visible, .o:focus-visible { outline: 2px solid #6ae; outline-offset: 1px; }
      svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
      #m { position: absolute; right: 0; top: 40px; min-width: 190px; max-width: 280px; padding: 6px; border-radius: 10px;
        background: rgba(24, 24, 24, .96); box-shadow: 0 6px 24px rgba(0, 0, 0, .45); color: #fff;
        font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; }
      #m[hidden] { display: none; }
      .o { display: block; width: 100%; text-align: left; padding: 6px 10px; border-radius: 6px; background: none; }
      .o:hover { background: rgba(255, 255, 255, .12); }
      .n { padding: 6px 10px; color: rgba(255, 255, 255, .85); }
      @media (prefers-reduced-motion: reduce) { #b { transition: none; } }`);
    root.adoptedStyleSheets = [css];
    // Made node by node: with Trusted Types (YouTube), a page's policy forbids innerHTML in here too.
    const add = (parent, name, attrs, ns = 'http://www.w3.org/1999/xhtml') => {
      const el = document.createElementNS(ns, name);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return parent.appendChild(el);
    };
    const SVG = 'http://www.w3.org/2000/svg';
    const icon = add(add(root, 'button', { id: 'b', 'aria-label': 'Download video', title: 'Download video', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }),
      'svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, SVG);
    add(icon, 'path', { d: 'M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10' }, SVG);
    add(root, 'div', { id: 'm', role: 'menu', 'aria-label': 'Download video', hidden: '' });
    btn = root.getElementById('b');
    menu = root.getElementById('m');
    // The page's own click handlers (a player's play and pause) never see clicks on the button or its menu.
    for (const t of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick']) root.addEventListener(t, e => e.stopPropagation());
    btn.addEventListener('click', e => { e.preventDefault(); if (open) close(); else choose(); });
    host.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    host.addEventListener('mouseleave', later);
  }

  /** The pointer is at x, y: the button goes to the playing video there, if any. */
  function at(x, y) {
    if (off) return;
    const v = document.elementsFromPoint(x, y).find(el => el.tagName === 'VIDEO');
    if (v && (!v.paused || v.currentTime > 0)) {
      const r = v.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 68) return show(v);
    }
    if (host && !open && !document.elementsFromPoint(x, y).includes(host)) later();
  }
  function show(v) {
    clearTimeout(hideTimer);
    if (!host) build();
    if (v !== video && open) close();
    video = v;
    // Inside an element shown full screen, or it wouldn't show.
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    const parent = fs && fs.tagName !== 'VIDEO' ? fs : document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
    host.style.setProperty('display', 'block', 'important');
    place();
  }
  function place() {
    if (!host || !video || host.style.display === 'none') return;
    const r = video.getBoundingClientRect();
    host.style.setProperty('left', `${Math.round(r.right - 10)}px`, 'important');
    host.style.setProperty('top', `${Math.round(Math.max(r.top, 0) + 10)}px`, 'important');
  }
  function later(e, ms = 1500) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (!open && host) host.style.setProperty('display', 'none', 'important'); }, ms);
  }

  function note(text) {
    menu.textContent = '';
    const p = document.createElement('div');
    p.className = 'n';
    p.setAttribute('role', 'status');
    p.textContent = text;
    menu.append(p);
  }
  async function choose() {
    open = true;
    const mine = ++run, v = video;
    btn.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    if (isLocked(v)) return note(PROTECTED);
    note('Finding qualities…');
    const r = await ask({ op: 'probe', src: String(v.currentSrc || v.src || '') });
    if (r.off) return shutdown();
    if (mine !== run || !open) return;
    if (r.protected || isLocked(v)) return note(PROTECTED);
    if (r.error || !r.options?.length) return note(r.error || "No video to save was found on this page.");
    menu.textContent = '';
    for (const o of r.options) {
      const b = document.createElement('button');
      b.className = 'o';
      b.setAttribute('role', 'menuitem');
      b.dataset.key = o.key;
      b.textContent = o.label;
      b.addEventListener('click', () => get(r.token, o.key, mine));
      menu.append(b);
    }
    menu.querySelector('button').focus({ preventScroll: true });
  }
  async function get(token, key, mine) {
    note('Starting…');
    const r = await ask({ op: 'get', token, key });
    if (r.off) return shutdown();
    if (mine !== run || !open) return;
    note(r.error || 'Saving. Open Video Downloader in the toolbar to follow it.');
    if (!r.error) setTimeout(() => { if (mine === run) close(); }, 4000);
  }
  function shutdown() { off = true; close(); host?.remove(); host = null; }
  /** Turned on again, or run in a page that was already open: a video may be playing. */
  function on() { off = false; for (const v of document.querySelectorAll('video')) if (!v.paused) started(v); }

  const seen = new WeakMap();   // video -> the address it was last pointed out for: once each, not at every seek
  /** A video started: the button shows for a few seconds, pointer or not. Not for small or silent ones (previews, ads). */
  function started(v) {
    if (off || open || v.tagName !== 'VIDEO' || v.muted || seen.get(v) === v.currentSrc) return;
    const r = v.getBoundingClientRect();
    if (r.width < 320 || r.height < 180 || r.bottom <= 0 || r.top >= innerHeight) return;
    seen.set(v, v.currentSrc);
    show(v);
    later(null, 5000);
  }
  for (const t of ['playing', 'volumechange']) addEventListener(t, e => { if (e.target.tagName === 'VIDEO' && !e.target.paused) started(e.target); }, true);
  function close() {
    open = false;
    run++;
    if (!host) return;
    btn.setAttribute('aria-expanded', 'false');
    menu.hidden = true;
    later();
  }

  let x = 0, y = 0, queued = false;
  addEventListener('mousemove', e => {
    x = e.clientX; y = e.clientY;
    if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; at(x, y); }); }
  }, true);
  addEventListener('scroll', place, true);
  addEventListener('resize', place);
  addEventListener('mousedown', e => { if (open && !e.composedPath().includes(host)) close(); }, true);
  addEventListener('keydown', e => { if (open && e.key === 'Escape') close(); }, true);
  // For the browser (turning the plugin off) and its tests, in this script world only.
  Object.defineProperty(window, '__sfwbVideo', { value: Object.freeze({
    at, get root() { return root; }, off: shutdown, on,
  }) });
  on();
})();
