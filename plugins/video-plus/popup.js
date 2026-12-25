// Video+ player's panel. It talks to the host only through window.sfwb (see plugins/SPEC.md):
//   sfwb.call('state') -> { media: { title, playing, live, sound } or null, rate, prefs }, and on the Mac cannot: ['silence'] while
//                          it can't be done there, system: none | off | on | blocked
//   sfwb.call('set', { key, value })   a preference; sfwb.call('rate', { rate })   the speed of the tab in use
// Host event 'state': the same object, sent when it changes.
const $ = id => document.getElementById(id);
const percent = i => { document.querySelector(`output[for=${i.id}]`).textContent = Math.round(i.value * 100) + '%'; };
const set = (key, value) => sfwb.call('set', { key, value }).then(render);
let prefs = {};

for (const [value, name] of [[0, 'Off'], [1, 'Low'], [2, 'Medium'], [3, 'High']]) {
  const b = document.createElement('button');
  b.setAttribute('role', 'radio');
  b.dataset.value = value;
  b.textContent = name;
  b.onclick = () => set('noise', value);
  $('noise').append(b);
}
$('noise').onkeydown = e => {
  const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key], b = d && $('noise').children[(prefs.noise + d + 4) % 4];
  if (b) { e.preventDefault(); b.click(); b.focus(); }
};
for (const [id, name, icon] of MEDIA_BUTTONS) {
  const b = document.createElement('button');
  b.innerHTML = mediaIcon(icon);
  b.title = name;
  b.setAttribute('aria-label', name);
  b.dataset.id = id;
  b.onclick = () => set('buttons', prefs.buttons.includes(id) ? prefs.buttons.filter(x => x !== id) : [...prefs.buttons, id]);
  $('buttons').append(b);
}
for (const i of document.querySelectorAll('[role=switch]')) i.onchange = () => {
  if (i.dataset.key !== 'system' || !i.checked) return set(i.dataset.key, i.checked);
  i.checked = false;   // on only after the warning
  $('ask').returnValue = '';
  $('ask').showModal();
};
$('ask').onclose = () => { if ($('ask').returnValue === 'yes') set('system', true); };
$('allow').onclick = () => sfwb.call('soundSettings');
for (const i of [$('opacity'), $('hover')]) i.oninput = () => { percent(i); set(i.dataset.key, Number(i.value)); };
const showRate = r => { $('rateOut').textContent = Number(Number(r).toFixed(2)) + '×'; $('normal').hidden = Number(r) === 1; };
$('rate').oninput = () => { showRate($('rate').value); sfwb.call('rate', { rate: Number($('rate').value) }); };
$('normal').onclick = () => { $('rate').value = 1; $('rate').oninput(); $('rate').focus(); };

function render(s) {
  if (!s) return;
  prefs = s.prefs;
  $('now').textContent = s.media ? `${s.media.playing ? 'Playing' : 'Paused'}: ${s.media.title || 'a video'}` : 'Play a video, and the buttons work on it.';
  if (!$('rate').matches(':active')) { $('rate').value = s.rate; showRate(s.rate); }
  $('rate').disabled = !!s.media?.live;
  const cannot = s.cannot || [];
  for (const i of document.querySelectorAll('[role=switch]')) { i.disabled = cannot.includes(i.dataset.key); i.checked = prefs[i.dataset.key] && !i.disabled; }
  const system = s.system || 'none';
  $('notYet').hidden = !cannot.includes('silence');
  $('notYet').textContent = system === 'none' ? 'not on the Mac yet' : 'needs the system sound, below';
  for (const b of $('noise').children) { const on = Number(b.dataset.value) === prefs.noise; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }
  for (const b of $('buttons').children) b.setAttribute('aria-pressed', prefs.buttons.includes(b.dataset.id));
  for (const i of [$('opacity'), $('hover')]) if (!i.matches(':active')) { i.value = prefs[i.dataset.key]; percent(i); }
  $('systemRow').hidden = system === 'none';
  $('blocked').hidden = system !== 'blocked';
  $('sound').hidden = system === 'on' || system === 'blocked' || !(s.media?.sound === 'blocked' && ((prefs.silence && !cannot.includes('silence')) || prefs.noise));
  $('sound').textContent = "This player doesn't share its sound with the browser, so silent parts and noise stay as they are here.";
}
sfwb.on('state', render);
sfwb.call('state').then(render);
