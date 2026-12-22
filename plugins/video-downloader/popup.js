// Video Downloader popup. It talks to the host only through window.sfwb (see plugins/SPEC.md), so it runs the same in
// both apps. Calls into the host module of this plugin:
//   sfwb.call('list') -> { setup, status, jobs: [{ id, title, site, quality, state, done, total, speed, error }],
//                          videos: [{ id, title, site, size, thumb, added }] }
//     setup: the download of yt-dlp and ffmpeg, { state, text, done, total }; state: held | downloading | installing |
//     error | unsupported | ready (only then does the rest apply).
//     jobs: what's being saved; state: active | waiting | paused | held | error; done, total: bytes (total 0 while
//     unknown); speed: bytes per second. videos: the saved ones, newest first; thumb: a data: URL or ''.
//     status: '' or one line from the host, such as why downloads are held.
//   sfwb.call('pause' | 'resume' | 'cancel', { id })  a job
//   sfwb.call('play' | 'reveal' | 'delete', { id })   a saved video (play opens it in a tab, offline)
//   sfwb.call('openFolder')
//   sfwb.call('retrySetup' | 'cancelSetup')        the download again after an error; cancelled (the plugin turns off)
// Host event 'progress': the same object as 'list', sent while anything changes.
const $ = id => document.getElementById(id);
const ICONS = {
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  resume: '<path d="M5 3l8 5-8 5z"/>',
  play: '<path d="M5 3l8 5-8 5z"/>',
  cancel: '<path d="M4 4l8 8M12 4l-8 8"/>',
  reveal: '<path d="M1.5 4.2a1 1 0 0 1 1-1h3.3l1.5 1.5h6.2a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>',
  delete: '<path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.5h6.6l.7-8.5"/>',
};
const STATES = { waiting: 'Starting', paused: 'Paused', held: 'Waiting for the VPN', error: 'Failed' };

function size(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'], i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i];
}

function meta(j) {
  if (j.state === 'error') return j.error || 'Failed';
  const of = j.total ? `${Math.floor(j.done / j.total * 100)}% of ${size(j.total)}` : size(j.done);
  return `${j.quality}, ` + (j.state === 'active' ? `${of}, ${size(j.speed)}/s` : `${STATES[j.state] || j.state}, ${of}`);
}

function button(kind, label, id) {
  const b = document.createElement('button');
  b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[kind]}</svg>`;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.dataset.kind = kind;
  b.onclick = () => {
    // Deleting asks for a second click: the button turns red and says so.
    if (kind === 'delete' && !b.dataset.armed) {
      b.dataset.armed = '1';
      b.title = 'Click again to delete';
      b.setAttribute('aria-label', 'Click again to delete ' + label.replace(/^Delete /, ''));
      setTimeout(() => { delete b.dataset.armed; b.title = label; b.setAttribute('aria-label', label); }, 3000);
      return;
    }
    sfwb.call(kind, { id }).then(r => r && r.videos && render(r));
  };
  return b;
}

function row(className, title, metaText, acts, err) {
  const li = document.createElement('li');
  li.className = className;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = name.title = title;
  const a = document.createElement('span');
  a.className = 'acts';
  a.append(...acts);
  const m = document.createElement('span');
  m.className = 'meta' + (err ? ' err' : '');
  m.textContent = metaText;
  li.append(name, a, m);
  return li;
}

/** Until yt-dlp and ffmpeg are there: what the download is doing, with Cancel, or Try Again after an error. */
function renderSetup(s) {
  const busy = !!s && s.state !== 'ready';
  $('setup').hidden = !busy;
  $('lists').hidden = $('folder').hidden = busy;
  if (!busy) return;
  $('setupText').textContent = s.text;
  $('setupText').className = s.state === 'error' || s.state === 'unsupported' ? 'err' : '';
  $('setupBar').hidden = s.state !== 'downloading';
  $('setupBar').value = s.total ? s.done / s.total : 0;
  $('setupCancel').hidden = s.state !== 'downloading' && s.state !== 'held';
  $('setupRetry').hidden = s.state !== 'error';
}

function render({ setup, status, jobs, videos }) {
  renderSetup(setup);
  $('status').hidden = !status;
  $('status').textContent = status || '';
  $('empty').hidden = jobs.length + videos.length > 0;
  $('savedTitle').hidden = !videos.length;
  $('jobs').textContent = '';
  for (const j of jobs.slice().reverse()) {   // newest first
    const acts = [];
    if (j.state === 'active' || j.state === 'waiting' || j.state === 'held') acts.push(button('pause', 'Pause ' + j.title, j.id));
    if (j.state === 'paused' || j.state === 'error') acts.push(button('resume', 'Resume ' + j.title, j.id));
    acts.push(button('cancel', 'Cancel ' + j.title, j.id));
    const li = row('job', j.title, meta(j), acts, j.state === 'error');
    li.dataset.id = j.id;
    li.dataset.state = j.state;
    if (j.state !== 'error') {
      const p = document.createElement('progress');
      p.max = 1;
      if (j.total) p.value = j.done / j.total;
      p.setAttribute('aria-label', j.title);
      li.append(p);
    }
    $('jobs').append(li);
  }
  $('videos').textContent = '';
  for (const v of videos) {
    const li = row('video', v.title, [v.site, size(v.size)].filter(Boolean).join(', '),
      [button('play', 'Play ' + v.title, v.id), button('reveal', 'Show ' + v.title + ' in folder', v.id), button('delete', 'Delete ' + v.title, v.id)]);
    li.dataset.id = v.id;
    const img = document.createElement('img');
    img.className = 'thumb';
    img.alt = '';
    if (v.thumb) img.src = v.thumb;
    li.prepend(img);
    $('videos').append(li);
  }
}

const refresh = () => sfwb.call('list').then(render);
$('folder').onclick = () => sfwb.call('openFolder');
$('setupCancel').onclick = () => sfwb.call('cancelSetup');
$('setupRetry').onclick = () => sfwb.call('retrySetup').then(render);
sfwb.on('progress', render);
refresh();
