'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

const W = 74, H = 104, from = 0x2d2c31, to = 0x9369f2;
const decode = n => n <= 10.31475 ? n / 3294.6 : ((n / 255 + .055) / 1.055) ** 2.4;
const encode = n => 255 * (n <= .0031308 ? n * 12.92 : 1.055 * n ** (1 / 2.4) - .055);
const luma = (r,g,b) => encode(.2126 * decode(r) + .7152 * decode(g) + .0722 * decode(b));
const weights = new Uint8Array(W * H), reference = new Uint16Array(W * H), data = new Uint8ClampedArray(W * H * 4);
const bands = [
  { y0: 13, y1: 22, level: 32 },
  { y0: 44, y1: 55, level: 64 },
  { y0: 76, y1: 85, level: 27 }
];
const pt = (x,y) => y * W + x;
const sample = (source,x,y) => Array.from(source.slice(4 * pt(x,y),4 * pt(x,y) + 4));
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const left = 28 + Math.round(Math.sin(y / 23) * 4);
  const inside = x >= left && x < left + 15 && y >= 7 && y < H - 8;
  const level = y <= 29 ? 32 : y <= 37 ? 32 + 4 * (y - 29) : y <= 61 ? 64 : y <= 71 ? 64 - 3.7 * (y - 61) : 27;
  const adjacent = x < left ? 135 : 88;
  const leak = y === 17 && x === 36; // deliberately unselected original speck
  const paint = inside ? Math.round(level) : adjacent;
  const index = pt(x,y);
  const offset = inside && !leak ? (x + y) % 3 - 1 : 0;
  data.set(leak ? [13,12,14,255] : [paint+1+offset,paint+offset,paint+5+offset,255], 4*index);
  weights[index] = inside && !leak ? 255 : 0;
  reference[index] = (y < 29 ? 49 : y < 64 ? 42 : 48) * 256;
}

function render(kernel, finish, replacement = to, swatch = from, mode = 'paint') {
  const out = data.slice();
  kernel.selectiveColorTransfer(data, W, H, { weights, surfaceWeights: weights }, swatch, replacement, {
    out, originalData: data, paintReferences: reference, paintReferenceY: 44,
    referenceSpace:'photo', mode, paintFinish: finish,
  });
  return out;
}
function levels(output) {
  return bands.map(({y0,y1}) => {
    let total = 0, count = 0;
    for (let y = y0; y <= y1; y++) for (let x = 34; x <= 39; x++) {
      if (!weights[pt(x,y)]) continue;
      total += luma(...sample(output,x,y)); count++;
    }
    return total / count;
  });
}
function range(values) { return Math.max(...values) - Math.min(...values); }

function check(kernel, label) {
  const rendered = render(kernel, true), old = render(kernel, false);
  const legacy = levels(old), corrected = levels(rendered);
  const span = range(corrected);
  const target = luma(147,105,242);
  console.log(label, 'upper/middle/lower:', corrected.map(x=>x.toFixed(1)).join('/'),
    '| legacy API:', legacy.map(x=>x.toFixed(1)).join('/'), '| span:', span.toFixed(1), '| target:', target.toFixed(1));
  assert.ok(span <= 27, 'same originally dark part does not split into three high-contrast paint colors');
  assert.ok(span >= 8 && corrected[1] > corrected[0] && corrected[1] > corrected[2], 'keep relief without flattening the part');
  assert.ok(corrected.every(y => Math.abs(y - target) <= 17), 'each band remains close to the paint-card light level');
  for (let v=0; v<H; v++) for (let x=0; x<W; x++) if(!weights[pt(x,v)])
    assert.deepEqual(sample(rendered,x,v), sample(data,x,v), 'deliberate misses and unselected surfaces never change');
  assert.deepEqual(render(kernel,true,to,from,'luminance'), render(kernel,false,to,from,'luminance'), 'hue-only path unchanged');
  return { rendered, levels: corrected };
}
const files = ['js/color-range-recolor.js','js/desktop/color-range-recolor.js'];
const load = file => { require(file); return globalThis.ColorRangeRecolor; };
const results = files.map(file => check(load(resolve(__dirname,'..',file)),file));
assert.deepEqual(...results);
const baseline = process.argv.slice(2).find(s => !s.startsWith('--'));
if (baseline) for (const [i,file] of files.entries()) {
  const prior=levels(render(load(resolve(baseline,file)),true));
  const after=results[i].levels;
  assert.ok(range(after) <= .6*range(prior), 'material lighting is more even than the prior shipped finish');
  console.log(file + ' prior shipped:', prior.map(x=>x.toFixed(1)).join('/'),
    '| gap:', range(prior).toFixed(1),'→',range(after).toFixed(1));
}
