// Fast Downloads popup. It talks to the host only through window.sfwb (see plugins/SPEC.md), so it runs the same in
// both apps. Calls into the host module of this plugin:
//   sfwb.call('list')            -> { status, downloads: [{ id, name, state, done, total, speed, error }] }
//                                   state: active | waiting | paused | held | complete | error
//                                   done, total: bytes (total 0 while unknown); speed: bytes per second
//                                   status: '' or one line from the host, such as why downloads are held
//   sfwb.call('pause',  { id })  sfwb.call('resume', { id })  sfwb.call('cancel', { id })  sfwb.call('reveal', { id })
//   sfwb.call('openFolder')
// Host event 'progress': the same object as 'list', sent while anything changes.
const $ = id => document.getElementById(id);
const ICONS = {
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  resume: '<path d="M5 3l8 5-8 5z"/>',
  cancel: '<path d="M4 4l8 8M12 4l-8 8"/>',
  reveal: '<path d="M1.5 4.2a1 1 0 0 1 1-1h3.3l1.5 1.5h6.2a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>',
};
const STATES = { waiting: 'Queued', paused: 'Paused', held: 'Waiting for the VPN', complete: 'Done', error: 'Failed' };

function size(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'], i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i];
}

function meta(d) {
  if (d.state === 'error') return d.error || 'Failed';
  if (d.state === 'complete') return size(d.total || d.done);
  const of = d.total ? `${Math.floor(d.done / d.total * 100)}% of ${size(d.total)}` : size(d.done);
  return d.state === 'active' ? `${of}, ${size(d.speed)}/s` : `${STATES[d.state] || d.state}, ${of}`;
}

function button(kind, label, id) {
  const b = document.createElement('button');
  b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[kind]}</svg>`;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.dataset.kind = kind;
  b.onclick = () => sfwb.call(kind, { id }).then(refresh);
  return b;
}

function render({ status, downloads }) {
  $('status').hidden = !status;
  $('status').textContent = status || '';
  $('empty').hidden = downloads.length > 0;
  const list = $('list');
  list.textContent = '';
  for (const d of downloads.slice().reverse()) {   // newest first
    const li = document.createElement('li');
    li.dataset.id = d.id;
    li.dataset.state = d.state;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = name.title = d.name;
    const acts = document.createElement('span');
    acts.className = 'acts';
    if (d.state === 'active' || d.state === 'waiting') acts.append(button('pause', 'Pause ' + d.name, d.id));
    if (d.state === 'paused' || d.state === 'error') acts.append(button('resume', 'Resume ' + d.name, d.id));
    if (d.state !== 'complete') acts.append(button('cancel', 'Cancel ' + d.name, d.id));
    else acts.append(button('reveal', 'Show ' + d.name + ' in folder', d.id));
    const m = document.createElement('span');
    m.className = 'meta' + (d.state === 'error' ? ' err' : '');
    m.textContent = meta(d);
    li.append(name, acts, m);
    if (d.state !== 'complete' && d.state !== 'error') {
      const p = document.createElement('progress');
      p.max = 1;
      if (d.total) p.value = d.done / d.total;
      p.setAttribute('aria-label', d.name);
      li.append(p);
    }
    list.append(li);
  }
}

const refresh = () => sfwb.call('list').then(render);
$('folder').onclick = () => sfwb.call('openFolder');
sfwb.on('progress', render);
sfwb.settings.get().then(s => {
  $('foot').textContent = `${s.split} parts per download. Torrents ${s.torrents ? 'on' : 'off'}.`;
});
refresh();
