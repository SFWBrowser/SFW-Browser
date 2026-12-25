// Video+ player (plugins/video-plus): the part inside the pages. Runs in every frame, in a script world of the browser's
// own (the page can't see or call it), and only while the plugin is on. It tells the host which video or audio the person
// is using, does what the floating buttons and the panel ask, and looks after resuming, intros, speed and sound.
//
// The host answers webkit.messageHandlers.sfwbPlus. Every message carries `frame`, a random name for this script:
//   { op: 'hello' }                          -> the settings: { resume, intro, next, silence, noise, rate, host }; host: the
//                                               browser itself listens to the sound (Mac), and calls quiet() for silent parts
//   { op: 'media', id, playing, chosen, … }  a media the person chose, or a change in it (see tell())
//   { op: 'gone', id }, { op: 'bye' }        it left the page; the page is going
//   { op: 'resume', duration }               -> { time } where this video was left, 0 when not known
//   { op: 'save', duration, time }           where it is now; time 0: forget it
//   { op: 'rate', rate }                     the site's own speed menu was used
//   { op: 'next' }                           an episode ended: the host asks the page's top frame for the next one
// { off: true } to any of them once the plugin is turned off. The host calls __sfwbPlus.run(id, command, value),
// .config(settings), .next(), .quiet(yes) and .off().
(() => {
  const handler = () => window.webkit?.messageHandlers?.sfwbPlus;
  if (!handler()) return;
  if (window.__sfwbPlus) return window.__sfwbPlus.on();
  const frame = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  let on = true, cfg = { rate: 1 }, current = null, count = 0;   // current: the media of this frame the person uses
  const post = m => {
    let r;
    try { r = Promise.resolve(handler().postMessage({ frame, ...m })); } catch { return Promise.resolve({}); }   // no handler any more: turned off
    return r.then(x => { if (x?.off) off(); return x || {}; }, () => ({}));
  };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const SITE = location.hostname, YOUTUBE = /(^|\.)youtube(-nocookie)?\.com$/.test(SITE), NETFLIX = /(^|\.)netflix\.com$/.test(SITE);

  // What is kept about each media element.
  const info = new WeakMap();   // { id, meant, loadedAt, rate, asked, savedAt, sound }
  const of = m => { if (!info.has(m)) info.set(m, { id: frame + ++count, meant: false, loadedAt: 0, rate: null, asked: false, savedAt: 0, sound: null }); return info.get(m); };

  // MARK: which media is the one in use. The floating buttons must never start another one, so a media counts only when
  // the person started it (a press on it or on its player), or when it is the page's main video, playing with sound.
  let press = { at: -1e9 };
  function onPress(e) {
    if (!e.isTrusted) return;
    press = { at: performance.now(), x: e.clientX, y: e.clientY, target: e.composedPath()[0], key: e.type === 'keydown' };
    for (const n of e.composedPath()) if (n instanceof ShadowRoot) watch(n);   // media events don't leave a shadow root
  }
  const audible = m => !m.muted && m.volume > 0 && !(m.readyState > 0 && m.audioTracks && m.audioTracks.length === 0);
  function pressed(m) {
    if (performance.now() - press.at > 1500) return false;
    const r = m.getBoundingClientRect(), shown = r.width > 1 && r.height > 1;
    if (!shown) return audible(m);   // an audio player: its controls are elsewhere on the page
    if (press.key) return main(m);
    if (press.x >= r.left && press.x <= r.right && press.y >= r.top && press.y <= r.bottom) return true;
    // Controls below the picture: the player that was pressed also holds the video.
    for (let n = press.target, i = 0; n && n !== document.body && n !== document.documentElement && i < 8; n = n.parentNode || n.host, i++) if (n.contains?.(m)) return audible(m);
    return false;
  }
  function main(m) {
    const r = m.getBoundingClientRect();
    return m.tagName === 'VIDEO' && r.width >= Math.min(400, innerWidth * .5) && r.height >= Math.min(200, innerHeight * .3);
  }
  const ad = m => !!m.closest?.('.ad-showing') || (YOUTUBE && !!document.querySelector('.html5-video-player.ad-showing')?.contains(m));
  const chosen = m => of(m).meant || (audible(m) && !document.hidden && main(m) && !(m.duration < 60) && !ad(m));

  function tell(m) {
    const s = of(m);
    post({ op: 'media', id: s.id, playing: !m.paused && !m.ended, audible: audible(m), chosen: chosen(m), muted: m.muted || m.volume === 0,
      volume: m.volume, rate: cfg.rate, live: m.duration === Infinity, time: m.currentTime, duration: isFinite(m.duration) ? m.duration : 0, sound: s.sound });
  }

  const EVENTS = ['play', 'playing', 'pause', 'ended', 'volumechange', 'ratechange', 'loadstart', 'loadedmetadata', 'durationchange', 'seeked', 'timeupdate', 'waiting'];
  const watched = new WeakSet(), alone = new WeakSet();
  function watch(root) {
    if (watched.has(root)) return;
    watched.add(root);
    for (const t of EVENTS) root.addEventListener(t, onMedia, true);
  }
  function onMedia(e) {
    const m = e.target;
    if (!on || !(m instanceof HTMLMediaElement) || !e.isTrusted) return;
    if (e.currentTarget === m && m.isConnected) return;   // seen by the document already
    const s = of(m);
    switch (e.type) {
      case 'loadstart': Object.assign(s, { meant: s.meant && m === current, loadedAt: performance.now(), asked: false, sound: wired.has(m) ? s.sound : null }); return;
      case 'loadedmetadata': case 'durationchange': resume(m); return;
      case 'play': if (pressed(m)) s.meant = true; break;
      case 'playing': break;
      case 'volumechange': if (!m.paused && pressed(m)) s.meant = true; break;
      case 'ratechange': rateChanged(m); break;
      case 'waiting': quiet(m, false); return;
      case 'timeupdate': if (m === current) keep(m); return;
      case 'seeked': if (m === current) keep(m, true); return;
      case 'pause': keep(m, true); quiet(m, false); break;
      case 'ended': keep(m, true); if (m === current && cfg.next && m.duration >= 120) setTimeout(() => { if (on && m.ended && m === current) next() || post({ op: 'next' }); }, 2500); break;
    }
    if (m !== current) {
      if (m.paused || m.ended || !chosen(m)) return;
      if (current && !current.paused && !audible(m)) return;   // a silent clip next to what is playing
      current = m;
      if (!alone.has(m)) { alone.add(m); for (const t of EVENTS) m.addEventListener(t, onMedia); }   // taken out of the page, only it hears its events
    }
    if (e.type === 'playing') { setRate(m); listen(m); }
    if (e.type === 'pause' && !m.isConnected) setTimeout(() => { if (m === current && !m.isConnected && m.paused) gone(); }, 500);
    tell(m);
  }
  function gone() { if (current) post({ op: 'gone', id: of(current).id }); current = null; }

  // MARK: what the buttons and the panel ask
  function run(id, command, value) {
    const m = current;
    if (!m || of(m).id !== id) return post({ op: 'gone', id });
    if (!m.isConnected && m.paused) return gone();
    const seek = d => {
      if (NETFLIX || !m.seekable.length) return;   // Netflix stops with an error when its video is moved from outside
      m.currentTime = clamp(m.currentTime + d, m.seekable.start(0), Math.max(0, m.seekable.end(m.seekable.length - 1) - .1));
    };
    const volume = d => { if (m.muted && d > 0) m.muted = false; m.volume = clamp(Math.round((m.volume + d) * 10) / 10, 0, 1); };
    switch (command) {
      case 'play': if (m.paused || m.ended) m.play().catch(() => {}); else m.pause(); break;
      case 'back': seek(-10); break;
      case 'forward': seek(10); break;
      case 'mute': if (m.muted || m.volume === 0) { m.muted = false; if (m.volume === 0) m.volume = .5; } else m.muted = true; break;
      case 'down': volume(-.1); break;
      case 'up': volume(.1); break;
    }
  }

  // MARK: going on where it was left. The host files a video under the tab's address and its length.
  const START = /[?&#](t|start|time_continue)=/;
  const long = m => m.tagName === 'VIDEO' && m.duration >= 120 && m.duration !== Infinity && !ad(m);
  async function resume(m) {
    const s = of(m);
    if (s.asked || !cfg.resume || !long(m)) return;
    s.asked = 'asking';
    const at = s.loadedAt, { time } = START.test(location.href) ? {} : await post({ op: 'resume', duration: m.duration });
    if (s.loadedAt !== at || !on) return;
    if (time > 0 && time < m.duration - 5 && m.currentTime < 5) m.currentTime = Math.max(0, time - 2);   // the site may have put it back itself
    s.asked = true;
  }
  function keep(m, now) {
    const s = of(m), t = m.currentTime, d = m.duration;
    if (m !== current || !cfg.resume || s.asked !== true || !long(m) || (!now && performance.now() - s.savedAt < 5000)) return;
    s.savedAt = performance.now();
    if (m.ended || t > d * .95 || t < 20) post({ op: 'save', duration: d, time: 0 });
    else if (t >= 30) post({ op: 'save', duration: d, time: t });
  }

  // MARK: speed. The host keeps one for each tab; a change in the site's own menu counts as well.
  let isQuiet = false;
  function setRate(m) {
    if (m.duration === Infinity) return;   // live
    const want = isQuiet ? clamp(cfg.rate * 3, 4, CHROMIUM ? 8 : 4) : cfg.rate, s = of(m);
    if (s.rate === null && want === 1) return;   // never touched
    s.rate = want;
    if (Math.abs(m.playbackRate - want) > .01) m.playbackRate = want;
  }
  function rateChanged(m) {
    const s = of(m);
    if (m !== current || isQuiet || m.duration === Infinity || Math.abs(m.playbackRate - (s.rate ?? 1)) < .01) return;
    if (performance.now() - s.loadedAt < 1500) return setRate(m);   // a player setting itself up
    s.rate = cfg.rate = m.playbackRate;
    post({ op: 'rate', rate: cfg.rate });
  }
  function quiet(m, q) {
    q = q && cfg.silence && m === current && !m.paused && !m.seeking && m.readyState >= 3 && audible(m);
    if (q === isQuiet) return;
    isQuiet = q;
    setRate(m);
  }

  // MARK: intros and episodes: the site's own buttons are pressed, nothing is guessed.
  const INTRO = /\b(skip|saltar|omitir|pular|passer)\b.{0,12}\b(intro|introduction|opening|op|recap|introducción|abertura)\b|(intro|açılış|jenerik|giriş|özet)\S*\s+(atla|geç)|(intro|vorspann|rückblick) überspringen/i;
  const NEXT = /\b(next|siguiente|próximo|nächste)\s+(episode|ep|episodio|episódio|folge)\b|épisode suivant|sonraki\s+b[öo]l[üu]m/i;
  const label = e => `${e.textContent.length < 80 ? e.textContent : ''} ${e.getAttribute('aria-label') || ''} ${e.title || ''}`.replace(/\s+/g, ' ').trim();
  const shown = e => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 4 && r.height > 4 && c.visibility !== 'hidden' && c.opacity !== '0' ? r : null; };
  const clicked = new WeakMap();
  function skipIntro() {
    const m = current;
    if (!m || m.paused || !cfg.intro) return;
    const v = m.getBoundingClientRect();
    for (const b of document.querySelectorAll('button, [role=button], [class*=skip i]')) {
      if (b.tagName === 'A' && b.hasAttribute('href') || performance.now() - (clicked.get(b) ?? -1e9) < 10000 || !INTRO.test(label(b))) continue;
      const r = shown(b);
      if (!r || r.right < v.left || r.left > v.right || r.bottom < v.top || r.top > v.bottom) continue;   // over the video
      clicked.set(b, performance.now());
      b.click();
      return;
    }
  }
  /** Goes to the page's next episode; false when it names none. */
  function next() {
    const all = [...document.querySelectorAll('a[href], button, [role=button]')].filter(e => NEXT.test(label(e)) && shown(e));
    const e = all.find(x => x.tagName === 'A' && /^https?:/.test(x.href) && x.origin === location.origin && x.href.split('#')[0] !== location.href.split('#')[0]) || all.find(x => x.tagName !== 'A');
    if (!e) return false;
    if (e.tagName === 'A') location.href = e.href; else e.click();   // by address: a click could open an ad on some sites
    return true;
  }

  // MARK: sound: skipping silence and removing noise. The media's sound goes through Web Audio, and once it does it can't
  // go back, so only where that surely works: a sound the browser won't hand over would come out as nothing.
  const wired = new WeakMap(), CHROMIUM = 'captureStream' in HTMLMediaElement.prototype;
  let audio = null;
  async function allowed(m) {
    const src = m.currentSrc;
    if (m.srcObject || m.mediaKeys || !src) return false;
    if (/^(blob|data):/.test(src)) return CHROMIUM;   // WebKit gives scripts no sound of a streaming player (measured: all zeros)
    try {
      const u = new URL(src);
      if (u.origin !== location.origin && m.crossOrigin === null) return false;
      const stop = new AbortController(), r = await fetch(src, { headers: { Range: 'bytes=0-0' }, mode: m.crossOrigin === null ? 'same-origin' : 'cors',
        credentials: m.crossOrigin === 'use-credentials' || m.crossOrigin === null ? 'include' : 'omit', signal: stop.signal });   // fails when it leads to another site
      const type = r.headers.get('content-type') || '';
      stop.abort();
      return r.ok && !/mpegurl/i.test(type) && !/\.m3u8\b/i.test(src);
    } catch { return false; }
  }
  /** Called when the media in use plays, and when a setting changes. */
  async function listen(m) {
    const s = of(m), need = cfg.silence || cfg.noise > 0;
    if (wired.has(m)) return tune(m);
    if (!need || cfg.host || s.sound || m !== current) return;
    s.sound = 'asking';
    const at = s.loadedAt, ok = await allowed(m);
    if (s.loadedAt !== at) return;
    try {
      if (!ok) throw 0;
      if (!audio) {
        const c = new AudioContext();
        await Promise.race([c.resume(), new Promise(r => setTimeout(r, 1500))]);
        if (c.state !== 'running') { c.close(); throw 0; }
        audio = c;
        try {
          const url = URL.createObjectURL(new Blob([`${Voice};registerProcessor('sfwb-voice', class extends AudioWorkletProcessor {
            constructor() { super(); this.v = Voice(sampleRate, q => this.port.postMessage(q)); this.port.onmessage = e => this.v.set(e.data); }
            process(i, o) { this.v.run(i[0][0], i[0][1] || i[0][0], o[0][0], o[0][1] || o[0][0]); return true; } })`], { type: 'text/javascript' }));
          await audio.audioWorklet.addModule(url);
          audio.worklet = true;
        } catch { audio.worklet = false; }   // the page's security policy: on the page's own thread then
      }
      const source = audio.createMediaElementSource(m);
      let set;
      if (audio.worklet) {
        const n = new AudioWorkletNode(audio, 'sfwb-voice', { outputChannelCount: [2] });
        n.port.onmessage = e => quiet(m, e.data);
        set = x => n.port.postMessage(x);
        source.connect(n).connect(audio.destination);
      } else {
        const n = audio.createScriptProcessor(2048, 2, 2), v = Voice(audio.sampleRate, q => quiet(m, q));
        n.onaudioprocess = e => v.run(e.inputBuffer.getChannelData(0), e.inputBuffer.getChannelData(1), e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1));
        set = v.set;
        source.connect(n).connect(audio.destination);
      }
      wired.set(m, set);
      m.addEventListener('volumechange', () => tune(m));   // for good: WebKit hands over the sound of a muted media too
      s.sound = 'ok';
      tune(m);
    } catch { s.sound = 'blocked'; }
    tell(m);
  }
  function tune(m) {
    if (!cfg.silence) quiet(m, false);
    wired.get(m)({ noise: (on && !cfg.host && cfg.noise) || 0, silence: on && !cfg.host && !!cfg.silence, volume: m.muted ? 0 : m.volume });
  }

  /** The sound itself, also run inside an audio worklet, so it uses nothing from outside. Background noise: a spectral
   *  gate (1024-point FFT, 75% overlap) that learns each frequency's noise floor from the quietest moments of the last
   *  1.5 seconds and turns down what doesn't stand out from it. Silence: `heard(true)` after 0.35 s near the floor. */
  function Voice(rate, heard) {
    const N = 1024, HOP = 256, win = new Float32Array(N), cos = new Float32Array(N / 2), sin = new Float32Array(N / 2), rev = new Uint16Array(N);
    for (let i = 0; i < N; i++) { win[i] = Math.sqrt(.5 - .5 * Math.cos(2 * Math.PI * i / N)); let r = 0; for (let b = 0; b < 10; b++) if (i >> b & 1) r |= 1 << 9 - b; rev[i] = r; }
    for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = -Math.sin(2 * Math.PI * i / N); }
    const re = new Float32Array(N), im = new Float32Array(N), inL = new Float32Array(N), inR = new Float32Array(N), outL = new Float32Array(N), outR = new Float32Array(N);
    const H = N / 2 + 1, power = new Float32Array(H), low = new Float32Array(H).fill(1e9), before = new Float32Array(H).fill(1e9), gain = new Float32Array(H).fill(1), raw = new Float32Array(H);
    const LEVELS = [null, [1.5, .4], [2.2, .2], [3, .08]];   // how far above the floor counts as sound; how much noise is left
    let noise = 0, silence = false, volume = 1, at = 0, frames = 0, still = 0, was = false, floor = 1, least = 1, blocks = 0;
    function fft(sign) {
      for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= N; size *= 2) for (let i = 0, half = size / 2, step = N / size; i < N; i += size) for (let k = 0; k < half; k++) {
        const c = cos[k * step], s = sign * sin[k * step], a = i + k, b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
    function clean() {
      // Left and right as one complex signal: the same gain for both keeps the stereo picture, with one transform.
      for (let i = 0; i < N; i++) { const j = (at + i) % N; re[i] = inL[j] * win[i]; im[i] = inR[j] * win[i]; }
      fft(1);
      const [over, left] = LEVELS[noise], swap = ++frames % Math.round(.75 * rate / HOP) === 0;
      for (let k = 0; k < H; k++) {
        const n = (N - k) % N, p = (re[k] * re[k] + im[k] * im[k] + re[n] * re[n] + im[n] * im[n]) / 2;
        power[k] = frames === 1 ? p : .7 * power[k] + .3 * p;
        if (power[k] < low[k]) low[k] = power[k];
        const under = 5 * Math.min(low[k], before[k]);   // the smallest of many is below the average: doubled
        if (swap) { before[k] = low[k]; low[k] = power[k]; }
        raw[k] = frames < 40 ? 1 : Math.max(left, Math.sqrt(Math.max(0, 1 - over * under / (power[k] + 1e-12))));
      }
      for (let k = 0; k < H; k++) {
        const g = (raw[Math.max(0, k - 1)] + raw[k] + raw[Math.min(H - 1, k + 1)]) / 3;
        gain[k] += (g > gain[k] ? .7 : .25) * (g - gain[k]);   // opens at once, closes softly
        const n = (N - k) % N;
        re[k] *= gain[k]; im[k] *= gain[k];
        if (n !== k) { re[n] *= gain[k]; im[n] *= gain[k]; }
      }
      fft(-1);
      for (let i = 0; i < N; i++) { const j = (at + i) % N, w = win[i] / N / 2; outL[j] += re[i] * w; outR[j] += im[i] * w; }
    }
    return {
      set(x) { if (x.noise && !noise) { outL.fill(0); outR.fill(0); } noise = x.noise; silence = x.silence; volume = x.volume; if (!silence || !volume) { still = 0; was = false; } },
      run(l, r, L, R) {
        const n = L.length;
        if (!l || !volume) { L.fill(0); R.fill(0); return; }
        if (silence && volume) {
          let sum = 0;
          for (let i = 0; i < n; i++) sum += l[i] * l[i] + r[i] * r[i];
          const level = Math.sqrt(sum / n / 2) / volume, s = n / rate;
          if (level > 0) least = Math.min(least, level);
          if ((blocks += s) > 3) { floor = least; least = 1; blocks = 0; }
          still = level < Math.max(.004, Math.min(.015, Math.min(floor, least) * 2)) ? still + s : 0;
          if (still > .35 !== was) heard(was = !was);
        }
        for (let i = 0; i < n; i++) {
          const a = l[i], b = r[i];   // read first: the output may be the same memory
          inL[at] = a; inR[at] = b;
          L[i] = noise ? outL[at] : a; R[i] = noise ? outR[at] : b;
          outL[at] = outR[at] = 0;
          at = (at + 1) % N;
          if (noise && at % HOP === 0) clean();
        }
      },
    };
  }

  // MARK: on and off
  function config(c) {
    if (!c || c.off) return;
    cfg = { ...cfg, ...c };
    if (current) { setRate(current); listen(current); tell(current); }
  }
  let ticks = 0;
  function start() {
    on = true;
    clearInterval(ticks);
    ticks = setInterval(skipIntro, 1000);
    post({ op: 'hello' }).then(c => {
      config(c);
      // Turned on with the page open: what already plays, or waits, counts from now on.
      for (const m of document.querySelectorAll('video, audio')) { if (m.readyState > 0) resume(m); if (!m.paused && !current && chosen(m)) onMedia({ target: m, type: 'playing', isTrusted: true, currentTarget: document }); }
    });
  }
  function off() {
    if (!on) return;
    on = false;
    clearInterval(ticks);
    if (current) { const m = current, s = of(m); isQuiet = false; if (s.rate !== null) m.playbackRate = 1; s.rate = null; if (wired.has(m)) tune(m); }
    current = null;
  }
  for (const t of ['pointerdown', 'pointerup', 'keydown']) addEventListener(t, onPress, true);
  watch(document);
  addEventListener('pagehide', () => { if (!on) return; if (current && !current.paused) keep(current, true); post({ op: 'bye' }); });
  addEventListener('pageshow', e => { if (e.persisted && on) post({ op: 'hello' }).then(config); });
  window.__sfwbPlus = { on: start, off, config, run, next: () => { if (on) next(); }, quiet: q => { if (on && current && !wired.has(current)) quiet(current, q); }, voice: Voice };
  start();
})();
