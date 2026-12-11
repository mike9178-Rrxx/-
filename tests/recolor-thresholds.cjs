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

// A lit plate, a dark panel line, and a second plate of the same paint.
// A second image replaces the lighting ramp with an almost isoluminant pigment transition.
function plateFixture(changeHue = false) {
  const width = 160, height = 64, pixels = new Uint8ClampedArray(width * height * 4);
  const seed = { x: 68, y: 32 }, target = [143, 158, 170];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let color = [39, 33, 36];
      if (x >= 8 && y >= 8 && y < 56 && x < 152 && !(x >= 130 && x < 134)) {
        const shade = Math.min(58, Math.max(-58, x - seed.x));
        const shift = Math.min(12, Math.max(0, x - 80));
        // Each step changes the kernel's luminance by just .011 on a 0–255 scale.
        color = changeHue ? [143 + 2 * shift, 158 - shift, 170] : target.map(v => v + shade);
      }
      pixels.set([...color, 255], 4*(y*width+x));
    }
  }
  return { pixels, width, height, opts: { target: '#8f9eaa', seeds: [seed], scope: 'local', tolerance: 40,
    coverage: 70, edgeExpand: 0, localBoundaryModel: true, allowGradualShading: true, autoEdgeBand: true } };
}

function selectPlate(kernel, plate, options) {
  return kernel.buildColorRangeMask(plate.pixels, plate.width, plate.height, { ...plate.opts, ...options });
}

function plateChecks(kernel) {
  const plate = plateFixture();
  const select = (hueTolerance, satTolerance, lightTolerance) =>
    selectPlate(kernel, plate, { hueTolerance, satTolerance, lightTolerance });
  const wide = select(100, 100, 100), tight = select(10, 12, 12);
  const zeroLight = select(100, 100, 0);
  const shadow = 32 * plate.width + 30;
  assert.equal(wide.weights[shadow], 255);
  assert.equal(zeroLight.weights[shadow], 0, 'gradual shading must respect a near-zero lighting range');
  const colorPlate = plateFixture(true);
  const pigment = (hueTolerance, satTolerance) =>
    selectPlate(kernel, colorPlate, { hueTolerance, satTolerance, lightTolerance: 100 });
  const hueZero = pigment(0, 100);
  const neighbor = 32 * plate.width + 110;
  console.log('2D plate wide/tight, hue-zero neighbor weight:', wide.count, tight.count, hueZero.weights[neighbor]);
  assert.ok(tight.count <= .8 * wide.count, 'tight independent limits must exclude at least 20% of the broad gradient');
  assert.equal(pigment(100, 100).weights[neighbor], 255, 'positive control: the adjacent pigment is reachable');
  for (const result of [hueZero, pigment(0, 0)]) {
    for (let y = 8; y < 56; y++) for (let x = 96; x < 126; x++) {
      assert.equal(result.weights[y * plate.width + x], 0, 'gradual shading must respect the hue boundary');
    }
  }
  for (const result of [wide, tight, zeroLight, hueZero]) {
    assert.equal(result.weights[32*plate.width+68], 255);
    for (let y=8; y<56; y++) for (let x=134; x<152; x++) {
      assert.equal(result.weights[y*plate.width+x], 0, 'no crossing the dark panel line');
    }
  }
  // Full soft-weight masks from the two pre-change kernels.
  const legacyHashes = [
    [0, 'b9b156c76128a95362bc3efe7fddbe9dd95b92c9062633b715270c5697ae05c9'],
    [10, 'be1a55ead2e311c048f7d94cf31130f306979086f93a94acd6a81d91ed12e71a'],
    [28, 'b6b6fe4968a1c57410e9a9afb57d07bf36730cf66b2e8f67146d4137bcab49b7'],
    [40, 'b6b6fe4968a1c57410e9a9afb57d07bf36730cf66b2e8f67146d4137bcab49b7'],
    [72, '988bf536aa6858680a911ad7a70da3808d15e102054be37566a55ab0bfbe720a'],
    [100, '988bf536aa6858680a911ad7a70da3808d15e102054be37566a55ab0bfbe720a']
  ];
  for (const [tolerance, expected] of legacyHashes) {
    const legacy = selectPlate(kernel, plate, { tolerance }).weights;
    assert.equal(hash(legacy), expected);
    assert.deepEqual(selectPlate(kernel, plate, { tolerance, hueTolerance: tolerance,
      satTolerance: tolerance, lightTolerance: tolerance }).weights, legacy);
  }
  return [wide, tight, zeroLight, hueZero].map(result => hash(result.weights));
}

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
    kernel.selectiveColorTransfer(rgba, colors.length, 1, result.weights, base.target, '#135ab5', { mode: 'color-filter' });
    outputs.push(hash(result.weights), hash(rgba));
  }
  return outputs;
}

assert.deepEqual(check(web), check(desktop));
assert.deepEqual(plateChecks(web), plateChecks(desktop));
console.log('PASS web/desktop: independent hue, saturation and light, connected seams, 24 linked masks, filter RGBA');

if (process.argv[2]) {
  // Optional comparison with source copies captured before the change.
  for (const [name, kernel] of [['js/color-range-recolor.js', web], ['js/desktop/color-range-recolor.js', desktop]]) {
    const previous = load(path.resolve(process.argv[2], name));
    const colors = Array.from({ length: 180 }, (_, i) => [55 + i % 61, 83 + i % 61, 117 + i % 61]);
    const pixels = row(colors);
    for (const tolerance of [0, 10, 28, 40, 72, 100]) {
      for (const changeHue of [false, true]) {
        const plate = plateFixture(changeHue);
        assert.deepEqual(selectPlate(kernel, plate, { tolerance }).weights,
          selectPlate(previous, plate, { tolerance }).weights);
      }
      for (const scope of [null, 'local', 'region', 'global']) {
        const opts = { target: '#456185', tolerance, coverage: 70, ...(scope ? { scope, seeds: [{ x: 14, y: 0 }],
          regionMask: new Uint8Array(colors.length).fill(1) } : {}) };
        const calc = impl => impl.buildColorRangeMask(pixels, colors.length, 1, opts).weights;
        assert.deepEqual(calc(kernel), calc(previous));
      }
    }
  }
  console.log('PASS 48 pre-change mask comparisons and 24 two-dimensional pre-change masks');
}
