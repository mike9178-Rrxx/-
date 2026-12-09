'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

function load(file) {
  require(file);
  return globalThis.ColorRangeRecolor;
}
const web = load('../js/color-range-recolor.js');
const desktop = load('../js/desktop/color-range-recolor.js');
const row = colors => Uint8ClampedArray.from(colors.flatMap(rgb => [...rgb, 255]));
const hash = a => crypto.createHash('sha256').update(a).digest('hex');

function check(kernel) {
  const target = [65, 115, 165];
  const hsl = row([target, [22, 39, 56], [182, 204, 226], [165, 65, 80], [65, 149, 165]]);
  const direct = opts => kernel.buildColorRangeMask(hsl, 5, 1,
    { target: '#4173a5', tolerance: 0, coverage: 0, ...opts }).weights;
  assert.equal(direct({})[1], 0);
  assert.equal(direct({})[2], 0);
  const light = direct({ lightTolerance: 95 });
  assert.ok(light[1] && light[2], 'light tolerance admits shadow and highlight');
  assert.equal(light[3], 0, 'different pigment stays out');
  assert.ok(direct({ hueTolerance: 65 })[4], 'wider hue admits the blue-green neighbor');
  assert.equal(direct({ hueTolerance: 0 })[4], 0);
  const vivid = row([target, [31, 115, 199]]);
  const saturation = satTolerance => kernel.buildColorRangeMask(vivid, 2, 1,
    { target: '#4173a5', tolerance: 0, coverage: 0, satTolerance }).weights[1];
  assert.equal(saturation(0), 0);
  assert.ok(saturation(90));

  // Matching pigment across a lighting ramp, followed by a chromatic seam.
  const colors = Array.from({ length: 101 }, (_, x) => target.map(v => v + x - 50));
  colors.push([115, 180, 215], [115, 180, 215], [185, 75, 70]);
  const pixels = row(colors);
  const base = { target: '#4173a5', tolerance: 40, seeds: [{ x: 50, y: 0 }], coverage: 0 };
  const select = opts => kernel.buildColorRangeMask(pixels, colors.length, 1, { ...base, ...opts });
  const dark = select({ lightTolerance: 0 });
  const loose = select({ lightTolerance: 95 });
  const tight = select({ lightTolerance: 95, hueTolerance: 0 });
  assert.ok(!dark.weights[2] && !dark.weights[98]);
  assert.ok(tight.weights[2] && tight.weights[98], 'local growth follows both arms of the ramp');
  assert.ok(loose.weights[102] && !tight.weights[102], 'hue slider controls the chromatic seam');
  assert.equal(loose.weights[103], 0);
  assert.ok(select({ scope: 'global', lightTolerance: 95 }).weights[102]);
  assert.equal(select({ scope: 'global', lightTolerance: 95, hueTolerance: 0 }).weights[102], 0,
    'a wide search must apply the hue limit even when the neighbor starts a separate flood');

  const outputs = [];
  for (const tolerance of [0, 10, 28, 40, 72, 100]) {
    const linked = { tolerance, hueTolerance: tolerance, satTolerance: tolerance, lightTolerance: tolerance };
    for (const scope of [null, 'local', 'global', 'region']) {
      const opts = scope ? { ...base, scope, regionMask: new Uint8Array(colors.length).fill(1) }
        : { target: base.target };
      const run = extra => kernel.buildColorRangeMask(pixels, colors.length, 1, { ...opts, ...extra }).weights;
      const legacy = run({ tolerance });
      assert.deepEqual(run(linked), legacy);
      outputs.push(hash(legacy));
    }
  }
  for (const result of [dark, loose, tight]) {
    const rgba = pixels.slice();
    kernel.selectiveColorTransfer(rgba, colors.length, 1, result.weights, base.target, '#135ab5', { mode: 'paint' });
    outputs.push(hash(result.weights), hash(rgba));
  }
  return outputs;
}

assert.deepEqual(check(web), check(desktop));
console.log('PASS web/desktop: independent hue, saturation and light, connected seams, 24 linked masks, paint RGBA');

if (process.argv[2]) {
  // Optional comparison with source copies captured before the change.
  for (const [name, kernel] of [['js/color-range-recolor.js', web], ['js/desktop/color-range-recolor.js', desktop]]) {
    const previous = load(path.resolve(process.argv[2], name));
    const colors = Array.from({ length: 180 }, (_, i) => [55 + i % 61, 83 + i % 61, 117 + i % 61]);
    const pixels = row(colors);
    for (const tolerance of [0, 10, 28, 40, 72, 100]) {
      for (const scope of [null, 'local', 'region', 'global']) {
        const opts = { target: '#456185', tolerance, coverage: 70, ...(scope ? { scope, seeds: [{ x: 14, y: 0 }],
          regionMask: new Uint8Array(colors.length).fill(1) } : {}) };
        const calc = impl => impl.buildColorRangeMask(pixels, colors.length, 1, opts).weights;
        assert.deepEqual(calc(kernel), calc(previous));
      }
    }
  }
  console.log('PASS 48 pre-change mask comparisons');
}
