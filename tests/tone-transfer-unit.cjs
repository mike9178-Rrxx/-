const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('../js/color-range-recolor.js');

const current = globalThis.ColorRangeRecolor;
const baseline = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, 'tone-fixtures', 'before-recolor.cjs'), 'utf8'), baseline);
const before = baseline.ColorRangeRecolor;
const W = 33, H = 13;
const y = ([r, g, b]) => .299 * r + .587 * g + .114 * b;
const linear = code => {
  const v = code / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
};
const lightY = ([r, g, b]) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
const pixel = (data, x, row = 6) => data.slice((row * W + x) * 4, (row * W + x) * 4 + 4);

function fixture(midpoint, light) {
  const src = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H);
  for (let row = 0; row < H; row++) {
    for (let x = 0; x < W; x++) {
      const p = row * W + x;
      const face = row > 0 && row < H - 1 && x > 0 && x < W - 1;
      let level = midpoint;
      if (x >= 21 && x <= 25) level += (light ? -1 : 1) * (38 + (x - 21) * 4);
      if (x === 16) level -= 12;
      if (x === 26) level += light ? 29 : 27;
      if (x === 29) level = light ? 1 : 252;
      if (x === 30) level = light ? 0 : 255;
      if (!face) level = 88;
      src.set(light ? [level, level, level, 255] : [level - 3, level, level + 8, 255], p * 4);
      weights[p] = face ? 255 : 0;
    }
  }
  // Simulate a boundary already painted by an earlier action and a protected source pixel.
  const transparent = 5 * W + 6;
  src[transparent * 4 + 3] = 7;
  const layer = src.slice();
  layer.set([22, 95, 18, 255], 0);
  return { src, layer, weights, transparent };
}

async function run(api, tone, light, swatch) {
  const { src, layer, weights, transparent } = fixture(tone, light);
  const paintReferences = await api.buildPaintReferencesAsync(src, W, H, weights);
  const out = layer.slice();
  api.selectiveColorTransfer(out, W, H, weights, '#405060', swatch,
    { originalData: src, mode: 'paint', coverage: 100, paintReferences });
  const bevel = Array.from({ length: 5 }, (_, i) => y(pixel(out, 21 + i)));
  for (let p = 0; p < weights.length; p++) {
    if (!weights[p] || p === transparent) assert.deepEqual(out.slice(p * 4, p * 4 + 4), layer.slice(p * 4, p * 4 + 4));
    assert.equal(out[p * 4 + 3], layer[p * 4 + 3]);
  }
  const crease = y(pixel(out, 15)) - y(pixel(out, 16));
  const sourceCreaseRatio = lightY(pixel(src, 16)) / lightY(pixel(src, 15));
  const outputCreaseRatio = lightY(pixel(out, 16)) / lightY(pixel(out, 15));
  const headroom = [y(pixel(out, 29)), y(pixel(out, 30))];
  return { midpoint: [...pixel(out, 12)].slice(0, 3), bevel, crease, sourceCreaseRatio, outputCreaseRatio, headroom };
}

function nearWhiteRamp(api) {
  const levels = [10, 80, 110, 140, 190, 230, 250, 255];
  const data = Uint8ClampedArray.from(levels.flatMap(level => [level, level, level, 255]));
  api.selectiveColorTransfer(data, levels.length, 1, new Uint8Array(levels.length).fill(255), '#0A0A0A', '#E4E6E8',
    { mode: 'paint', paintReferenceY: 10 });
  return levels.map((_, p) => [...data.subarray(p * 4, p * 4 + 3)]);
}

(async () => {
  const checks = [];
  for (const [name, tone, light, swatch, expected] of [
    ['dark to light', 44, false, '#9AA0A8', [154, 160, 168]],
    ['light to dark', 193, true, '#434950', [67, 73, 80]]
  ]) {
    const old = await run(before, tone, light, swatch);
    const result = await run(current, tone, light, swatch);
    console.log(name, JSON.stringify({ old, result }));
    checks.push(() => {
      assert.ok(result.midpoint.every((channel, i) => Math.abs(channel - expected[i]) <= 1), name + ' swatch midpoint');
      const deltas = result.bevel.slice(1).map((level, i) => (level - result.bevel[i]) * (light ? -1 : 1));
      // A change of paint also changes absolute display contrast. Preserve
      // ordering and physical relative contrast instead of old sRGB offsets.
      assert.ok(deltas.every(delta => delta > 0), name + ' keeps the bevel gradation');
      assert.ok(Math.abs(result.outputCreaseRatio - result.sourceCreaseRatio) < .04,
        name + ' retains the fine engraved line at proportional contrast');
      if (light) assert.equal(result.headroom[1], 0, 'a black source remains black');
      else assert.ok(result.headroom.every(level => level < 255), 'leave highlight headroom');
    });
  }
  const oldRamp = nearWhiteRamp(before), ramp = nearWhiteRamp(current);
  console.log('bright swatch with scalar reference', JSON.stringify({ oldRamp, ramp }));
  for (const check of checks) check();
  assert.ok(oldRamp.slice(1).every(([r, g, b]) => r === 255 && g === 255 && b === 255), 'legacy scalar clipping is reproduced');
  assert.ok(ramp.slice(1).every(([r, g, b]) => r < 255 || g < 255 || b < 255), 'highlights approach white without clipping');
  assert.ok(new Set(ramp.slice(1).map(rgb => rgb.join(','))).size >= 5, 'the shoulder retains multiple distinct highlight levels');
  console.log('Paint tone detail PASS: full coverage in both directions, midtone, bevel, crease, headroom and protected RGBA');
})().catch(error => { console.error(error); process.exitCode = 1; });
