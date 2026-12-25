// Video+ player's sound work (plugins/video-plus/page.js, Voice): how much noise goes, how much speech stays, and
// when it calls a part silent. Run by npm test.
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../../plugins/video-plus/page.js'), 'utf8');
const Voice = new Function(src.slice(src.indexOf('function Voice('), src.indexOf('  // MARK: on and off')) + '; return Voice;')();
const RATE = 48000;
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741824 - 1; };
// "Speech": 0.4 s of a buzzing vowel, 0.6 s of nothing.
const speech = i => { const t = i / RATE, on = t % 1 < .4; return on ? [1, 2, 3, 4, 5].reduce((s, h) => s + Math.sin(2 * Math.PI * 150 * h * t) / h, 0) * .08 : 0; };
function run(set, f, seconds, size = 128) {
  const heard = [], v = Voice(RATE, q => heard.push([+(at / RATE).toFixed(2), q])), out = new Float32Array(seconds * RATE);
  let at = 0;
  v.set({ noise: 0, silence: false, volume: 1, ...set });
  for (; at + size <= out.length; at += size) {
    const l = new Float32Array(size), L = new Float32Array(size), R = new Float32Array(size);
    for (let i = 0; i < size; i++) l[i] = f(at + i);
    v.run(l, l, L, R);
    if (L.some((x, i) => Math.abs(x - R[i]) > 1e-6)) assert.fail('left and right differ');
    out.set(L, at);
  }
  return { out, heard };
}
const db = (a, from, to) => { let s = 0, n = 0; for (let t = 4; t < a.length / RATE - 1; t++) for (let i = (t + from) * RATE; i < (t + to) * RATE; i++) { s += a[i | 0] ** 2; n++; } return 10 * Math.log10(s / n + 1e-20); };

test('noise: off leaves the sound as it is', () => {
  const f = i => speech(i) + 0; const { out } = run({}, f, 2);
  for (let i = 0; i < out.length; i += 97) assert.ok(Math.abs(out[i] - f(i)) < 1e-6);
});
test('noise: each level takes away more, and speech stays', () => {
  const noise = Array.from({ length: 10 * RATE }, () => rnd() * .01), mix = i => speech(i) + noise[i], lag = 1024 / RATE;
  const from = Float32Array.from({ length: 10 * RATE }, (_, i) => mix(i)), pause = db(from, .55, .95), talk = db(from, .1, .35);
  const got = [1, 2, 3].map(level => { const { out } = run({ noise: level }, mix, 10); return [pause - db(out, .55 + lag, .95 + lag), talk - db(out, .1 + lag, .35 + lag)]; });
  console.log('noise taken / speech lost (dB):', got.map(g => g.map(x => x.toFixed(1)).join(' / ')).join(', '));
  assert.ok(got[0][0] > 5 && got[1][0] > got[0][0] + 3 && got[2][0] > got[1][0] + 3, 'noise');
  assert.ok(got.every(g => Math.abs(g[1]) < 1.5), 'speech');
});
test('silence: called in the pauses, ended at the first sound', () => {
  const { heard } = run({ silence: true }, i => speech(i) + rnd() * .001, 5);
  assert.deepStrictEqual(heard.slice(0, 4).map(h => h[1]), [true, false, true, false]);
  assert.ok(heard.every(([t, q]) => q ? Math.abs(t % 1 - .75) < .04 : t % 1 < .02 || t % 1 > .99), JSON.stringify(heard));
  const muted = run({ silence: true, noise: 2, volume: 0 }, speech, 3);
  assert.deepStrictEqual(muted.heard, [], 'not while muted');
  assert.ok(muted.out.every(x => x === 0), 'and muted is muted: WebKit hands over the sound anyway');
  assert.deepStrictEqual(run({ silence: true, volume: .1 }, i => speech(i) * .1, 3).heard.length > 3, true, 'the volume makes no difference');
});
