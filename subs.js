// SFW Browser "keep subtitles opaque": finds the subtitles a page draws as text over a video and reports their text,
// place and style, so the browser can draw an opaque copy above its faded window. Subtitles burned into the picture
// are pixels, not text, and can't be found. Runs in every frame, in the browser's own script world (the page can't
// see or call it); a frame passes its subtitles up to its parent, and the top frame reports them all.
// The browser turns it on only while it is needed: window.__sfwbSubs.enable(true / false).
(() => {
  const handler = window.webkit?.messageHandlers?.sfwbSubs;
  if (window.__sfwbSubs || !handler) return;
  const KEY = '__sfwbSubs', isTop = window.parent === window;
  const PLAYERS = '.ytp-caption-window-container, .caption-window, .art-subtitle, .vjs-text-track-display, .jw-captions, '
    + '.jw-text-track-container, .plyr__captions';
  const GENERIC = '[class*="subtitle" i], [class*="caption" i]';
  // Player controls whose names mention subtitles or captions (the CC button, its menu) are not subtitles.
  const NOT_SUBS = 'button, [role="button"], [role="menu"], [role="menuitem"], [role="dialog"], [class*="button" i], '
    + '[class*="btn" i], [class*="menu" i], [class*="setting" i]';
  const MAX = 60;
  let on = false, last = '', timer = 0;
  const kids = new Map();   // a child frame's window -> { lines, vw }: its subtitles in its own CSS px

  const rgba = s => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return a > 0 ? [r, g, b, a] : null;
  };
  const shadows = s => [...(s || '').matchAll(/(rgba?\([^)]*\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px(?:\s+([\d.]+)px)?/g)]
    .map(m => [+m[2], +m[3], +(m[4] || 0), ...(rgba(m[1]) || [0, 0, 0, 0])]);
  const fontOf = cs => ({ size: parseFloat(cs.fontSize), weight: parseInt(cs.fontWeight) || 400, italic: cs.fontStyle !== 'normal', family: cs.fontFamily });
  const box = q => [q.left, q.top, q.width, q.height];
  /** The overlap of two [x, y, w, h] boxes, or null. */
  const cut = (a, b) => {
    const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]), w = Math.min(a[0] + a[2], b[0] + b[2]) - x, h = Math.min(a[1] + a[3], b[1] + b[3]) - y;
    return w > 0 && h > 0 ? [x, y, w, h] : null;
  };
  const shown = el => getComputedStyle(el).visibility === 'visible' && opacity(el) >= 0.05;
  function opacity(el) {
    let o = 1;
    for (let e = el; e && o > 0.05; e = e.parentElement) o *= +getComputedStyle(e).opacity;
    return o;
  }

  // One line of text: the box of the text itself, so the copy lands on the glyphs.
  const line = (text, q, font, color, shadow, bg, bgRect, radius = 0) => ({ text, x: q.left, y: q.top, w: q.width, h: q.height, font, color, shadows: shadow, bg, bgRect, radius });

  /** The lines of a text node as laid out, one per visual line (a long node wraps). */
  function textLines(n, text) {
    const r = document.createRange();
    r.selectNodeContents(n);
    const rects = [...r.getClientRects()].filter(q => q.width > 1 && q.height > 1);
    if (rects.length <= 1) return rects.length ? [[text, rects[0]]] : [];
    const out = [];
    for (const m of n.data.matchAll(/\S+/g)) {
      r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
      const q = r.getBoundingClientRect(), l = out[out.length - 1];
      if (q.width < 1) continue;
      if (l && Math.abs(q.top - l.top) < q.height / 2) { l.text += ' ' + m[0]; l.left = Math.min(l.left, q.left); l.right = Math.max(l.right, q.right); }
      else out.push({ text: m[0], left: q.left, right: q.right, top: q.top, bottom: q.bottom });
    }
    return out.map(l => [l.text, { left: l.left, top: l.top, width: l.right - l.left, height: l.bottom - l.top }]);
  }

  /** Subtitles drawn by the page: the text inside a subtitle box. */
  function domLines(root, vr, out) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode()) && out.length < MAX;) {
      const text = n.data.replace(/\s+/g, ' ').trim(), p = n.parentElement;
      if (!text || !p) continue;
      const cs = getComputedStyle(p);
      if (!shown(p)) continue;
      // The background behind it: the nearest box inside the subtitle area that has one.
      let bgEl = null, bg = null;
      for (let e = p; e; e = e === root ? null : e.parentElement) if ((bg = rgba(getComputedStyle(e).backgroundColor))) { bgEl = e; break; }
      for (const [t, q] of textLines(n, text)) {
        const cx = q.left + q.width / 2, cy = q.top + q.height / 2;
        if (cx < vr.left || cx > vr.right || cy < vr.top || cy > vr.bottom) continue;
        const b = bgEl && ([...bgEl.getClientRects()].find(r => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) || bgEl.getBoundingClientRect());
        out.push(line(t, q, fontOf(cs), rgba(cs.color) || [255, 255, 255, 1], shadows(cs.textShadow), bg, b && box(b), bgEl ? parseFloat(getComputedStyle(bgEl).borderTopLeftRadius) || 0 : 0));
      }
    }
  }

  // Subtitles the browser itself draws from a <track> (WebVTT): not in the page's DOM, so laid out here the way WebKit
  // (Safari 18) and Electron's Chromium do by default, as measured: in the element's box, not the letterboxed picture;
  // a font 5% of its height (WebKit) or of its smaller side (Chromium); lines stacked up from the bottom. WebKit: one
  // rounded box per cue on 50% black, 2px above and below, each line a step of its height plus 4px. Chromium: a box per
  // line on 80% black, no padding.
  const chromium = /Chrome\//.test(navigator.userAgent);
  let ctx;
  const heard = new WeakSet();   // tracks whose cue changes call for a look at once
  function cueLines(v, vr, out) {
    const cues = [];
    for (const t of v.textTracks) {
      if (!heard.has(t)) { heard.add(t); t.addEventListener('cuechange', soon); }
      if (t.mode === 'showing' && /^(subtitles|captions)$/.test(t.kind) && t.activeCues) cues.push(...t.activeCues);
    }
    if (!cues.length) return;
    const x = vr.left + v.clientLeft, y = vr.top + v.clientTop, w = v.clientWidth, h = v.clientHeight;
    const fs = (chromium ? Math.min(w, h) : h) * 0.05, L = chromium ? fs * 1.15 : Math.ceil(fs * 1.15);
    const step = chromium ? L : L + 4, pad = chromium ? 0 : fs * 0.12;
    const font = { size: fs, weight: 400, italic: false, family: chromium ? 'sans-serif' : '-apple-system, sans-serif' };
    const white = [255, 255, 255, 1], bg = [0, 0, 0, chromium ? 0.8 : 0.5];
    ctx ??= document.createElement('canvas').getContext('2d');
    ctx.font = `${fs}px ${font.family}`;
    let bottom = y + h;   // cues with line "auto" stack up from the bottom
    for (const c of cues) {
      if (c.vertical || out.length >= MAX) continue;
      const size = (c.size ?? 100) / 100 * w;
      const pos = c.position === 'auto' || c.position == null ? ({ start: 0, left: 0, end: 100, right: 100 }[c.align] ?? 50) : c.position;
      const pa = !c.positionAlign || c.positionAlign === 'auto' ? ({ start: 'line-left', left: 'line-left', end: 'line-right', right: 'line-right' }[c.align] || 'center') : c.positionAlign;
      const left = Math.max(x, Math.min(x + w - size, x + pos / 100 * w - (pa === 'center' ? size / 2 : pa === 'line-right' ? size : 0)));
      const lines = [];
      for (const para of (c.getCueAsHTML?.().textContent ?? c.text ?? '').split('\n')) {
        let cur = '';
        for (const word of para.split(/\s+/).filter(Boolean)) {
          const next = cur ? cur + ' ' + word : word;
          if (cur && ctx.measureText(next).width > size - 2 * pad) { lines.push(cur); cur = word; } else cur = next;
        }
        if (cur) lines.push(cur);
      }
      if (!lines.length) continue;
      const n = lines.length;
      let top;
      if (c.line === 'auto' || c.line == null) { top = bottom - n * step; bottom = top; }
      else if (c.snapToLines) top = c.line >= 0 ? y + c.line * step : y + h + (c.line + 1 - n) * step;
      else top = y + c.line / 100 * h - (c.lineAlign === 'center' ? n * step / 2 : c.lineAlign === 'end' ? n * step : 0);
      const placed = lines.map((t, i) => {
        const tw = ctx.measureText(t).width;
        const tx = c.align === 'start' || c.align === 'left' ? left + pad : c.align === 'end' || c.align === 'right' ? left + size - pad - tw : left + (size - tw) / 2;
        return { t, q: { left: tx, top: top + (chromium ? 0 : 2) + i * L, width: tw, height: L } };
      });
      const x0 = Math.min(...placed.map(p => p.q.left)) - pad, x1 = Math.max(...placed.map(p => p.q.left + p.q.width)) + pad;
      placed.forEach(({ t, q }, i) => out.push(chromium
        ? line(t, q, font, white, [], bg, [q.left - pad, q.top, q.width + 2 * pad, L])
        : line(t, q, font, white, [], i ? null : bg, i ? null : [x0, top, x1 - x0, n * L + 4], fs / 4)));
    }
  }

  /** The player around a video: its ancestors that are still about the video's size. */
  function playerOf(v, vr) {
    let el = v.parentElement || v;
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 5; p = p.parentElement, i++) {
      const q = p.getBoundingClientRect();
      if (q.width * q.height > vr.width * vr.height * 2.5) break;
      el = p;
    }
    return el;
  }

  /** This frame's subtitles, in its CSS px. */
  function scan() {
    const out = [], seen = new Set();
    for (const v of document.querySelectorAll('video')) {
      const vr = v.getBoundingClientRect();
      if (vr.width < 2 || vr.height < 2 || (v.paused && !v.currentTime) || !shown(v)) continue;
      cueLines(v, vr, out);
      const roots = [...playerOf(v, vr).querySelectorAll(PLAYERS + ', ' + GENERIC)]
        .filter(e => !seen.has(e) && !e.matches(NOT_SUBS) && !e.closest('button, [role="button"], [role="menu"], [role="dialog"]'));
      for (const e of roots) {
        // Only the outermost box, and only text over the video (a box may be empty itself, with its text placed absolutely).
        if (roots.some(o => o !== e && o.contains(e))) continue;
        seen.add(e);
        domLines(e, vr, out);
      }
    }
    // Frames below: placed where their <iframe> is, and clipped to it (a frame shows only part of its page).
    for (const [win, k] of kids) {
      const f = [...document.querySelectorAll('iframe, frame')].find(f => f.contentWindow === win);
      if (!f) { kids.delete(win); continue; }
      if (!shown(f)) continue;
      const fr = f.getBoundingClientRect(), cs = getComputedStyle(f), pl = parseFloat(cs.paddingLeft), pt = parseFloat(cs.paddingTop);
      const ox = fr.left + f.clientLeft + pl, oy = fr.top + f.clientTop + pt;
      const iw = f.clientWidth - pl - parseFloat(cs.paddingRight), ih = f.clientHeight - pt - parseFloat(cs.paddingBottom), s = k.vw > 0 ? iw / k.vw : 1;
      const map = r => r && [ox + r[0] * s, oy + r[1] * s, r[2] * s, r[3] * s];
      for (const l of k.lines) {
        const clip = cut(map(l.clip) || [ox, oy, iw, ih], [ox, oy, iw, ih]), r = map([l.x, l.y, l.w, l.h]);
        if (!clip || !cut(r, clip) || out.length >= MAX) continue;
        out.push({ ...l, x: r[0], y: r[1], w: r[2], h: r[3], font: { ...l.font, size: l.font.size * s },
          shadows: l.shadows.map(([a, b, c, ...col]) => [a * s, b * s, c * s, ...col]), bgRect: map(l.bgRect), radius: (l.radius || 0) * s, clip });
      }
    }
    return out;
  }

  /** What to send: to the browser, in visual-viewport CSS px (it multiplies by its zoom and this scale); to a parent frame, as is. */
  function message(lines) {
    if (!isTop) return { [KEY]: 'subs', lines, vw: window.innerWidth };
    const vv = window.visualViewport, dx = vv?.offsetLeft || 0, dy = vv?.offsetTop || 0;
    const move = r => r && [r[0] - dx, r[1] - dy, r[2], r[3]];
    return { subs: lines.map(l => ({ ...l, x: l.x - dx, y: l.y - dy, bgRect: move(l.bgRect), clip: move(l.clip) })), scale: vv?.scale || 1 };
  }
  // Looks ten times a second (every frame cost a page's worth of layout queries 60 times a second), and at once when a
  // video's WebVTT cue changes, so a new line shows without waiting for the next look.
  function tick() {
    clearTimeout(timer);
    timer = on ? setTimeout(tick, 100) : 0;
    if (!on || document.hidden) return;
    const m = message(scan()), s = JSON.stringify(m);
    if (s !== last) { last = s; if (isTop) handler.postMessage(m); else window.parent.postMessage(m, '*'); }
  }
  const soon = () => { if (on) tick(); };
  function enable(v) {
    on = !!v;
    for (const f of document.querySelectorAll('iframe, frame')) f.contentWindow?.postMessage({ [KEY]: 'on', on }, '*');
    if (on) { last = ''; if (!timer) tick(); }
    else { clearTimeout(timer); timer = 0; kids.clear(); last = ''; if (isTop) handler.postMessage({ subs: [], scale: 1 }); }
  }

  const num = x => typeof x === 'number' && isFinite(x);
  window.addEventListener('message', e => {
    const m = e.data;
    if (!m || typeof m !== 'object' || !(KEY in m)) return;
    if (m[KEY] === 'on' && e.source === window.parent && !isTop) { if (on !== !!m.on) enable(m.on); return; }
    // From a frame below: only from one of this frame's own <iframe>s.
    if (![...document.querySelectorAll('iframe, frame')].some(f => f.contentWindow === e.source)) return;
    if (m[KEY] === 'hello') { e.source.postMessage({ [KEY]: 'on', on }, '*'); return; }
    if (m[KEY] === 'subs' && on && Array.isArray(m.lines) && num(m.vw)) {
      kids.set(e.source, { vw: m.vw, lines: m.lines.slice(0, MAX).filter(l => l && typeof l.text === 'string' && [l.x, l.y, l.w, l.h].every(num)
        && l.font && num(l.font.size) && Array.isArray(l.shadows) && l.shadows.every(x => Array.isArray(x) && x.length === 7 && x.every(num))
        && [l.clip, l.bgRect].every(r => !r || (Array.isArray(r) && r.length === 4 && r.every(num)))).map(l => ({ ...l, text: l.text.slice(0, 500) })) });
    }
  });

  window.__sfwbSubs = { enable };
  if (isTop) Promise.resolve(handler.postMessage({ ask: 1 })).then(v => { if (v === true) enable(true); }, () => {});
  else window.parent.postMessage({ [KEY]: 'hello' }, '*');
})();
