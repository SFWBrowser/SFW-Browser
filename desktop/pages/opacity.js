// The opacity panel's controls, shown under the toolbar's button (bar.html) and under the button that stays while clicks
// go through the window (through.html). Fills `el` and returns the function that shows the state.
function opacityControls(el, call) {
  el.classList.add('opacity');
  el.innerHTML = `<div class="opacityOnly">Opacity</div>
    <div class="range opacityOnly"><input id="slider" type="range" min="0.5" max="1" step="0.01" aria-label="Window opacity"><output></output></div>
    <label class="sw opacityOnly"><span>Another under the pointer</span><input type="checkbox" role="switch" id="hoverOn"></label>
    <div class="range opacityOnly"><input id="hoverSlider" type="range" min="0.5" max="1" step="0.01" aria-label="Window opacity under the pointer"><output></output></div>
    <label class="sw"><span>Let clicks through</span><input type="checkbox" role="switch" id="through" aria-describedby="throughNote"></label>
    <div class="status" id="throughNote">Clicks go to the app behind, and the window stays on top. Only this button can be clicked: use it to turn this off.</div>`;
  const $ = id => el.querySelector('#' + id), percent = i => { i.nextElementSibling.textContent = Math.round(i.value * 100) + '%'; };
  $('slider').oninput = () => { percent($('slider')); call('setOpacity', $('slider').value); };
  $('hoverSlider').oninput = () => { percent($('hoverSlider')); call('setHover', true, $('hoverSlider').value); };
  $('hoverOn').onchange = () => { $('hoverSlider').disabled = !$('hoverOn').checked; call('setHover', $('hoverOn').checked, $('hoverSlider').value); };
  $('through').onchange = () => call('setThrough', $('through').checked);
  return s => {
    for (const e of el.querySelectorAll('.opacityOnly')) e.hidden = !s.canFade;   // Linux windows have no opacity
    for (const [i, v] of [[$('slider'), s.opacity], [$('hoverSlider'), s.hover]]) { i.min = s.minOpacity; if (document.activeElement !== i || !i.matches(':active')) i.value = v; percent(i); }
    $('hoverOn').checked = s.hoverOn;
    $('hoverSlider').disabled = !s.hoverOn;
    $('through').checked = s.through;
  };
}
