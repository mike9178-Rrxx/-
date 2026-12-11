const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const C = globalThis.ColorRangeRecolor;
const W = 76, H = 54;
const paint = [62, 112, 181], back = [205, 203, 196];
const target = { r: paint[0], g: paint[1], b: paint[2] };
const seed = { x: 18, y: 20, target };
const at = (x, y) => y * W + x;

function fixture(hard, backdrop = back, surface = paint) {
  const source = new Uint8ClampedArray(W * H * 4), expected = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const edge = 26 + Math.floor(y * 0.38);
    for (let x = 0; x < W; x++) {
      let cover = 0;
      if (y >= 9 && y < 46 && x >= 8) {
        cover = x < edge ? 1 : x === edge ? hard ? 1 : .70 : !hard && x === edge + 1 ? .27 : 0;
      }
      if (x >= 15 && x <= 19 && y >= 27 && y <= 30) cover = 0; // Opening.
      // Two-pixel extension and pointed tip adjacent to the main plate.
      if (y === 24 && x >= 4 && x < 8 || y === 25 && x >= 6 && x < 8) cover = 1;
      const p = at(x, y);
      const alpha = x === 37 && y === 25 ? 0 : 255;
      source.set([...surface.map((c, i) => backdrop[i] + cover * (c - backdrop[i])), alpha], p * 4);
      expected[p] = alpha ? Math.round(255 * cover) : 0;
    }
  }
  return { source, expected };
}

const select = (source, opts = {}) => C.buildConnectedSelectionAsync(source, W, H, {
  target, seeds: [seed], tolerance: 40, coverage: 70, edgeExpand: 0, ...opts
});

(async () => {
  const { source, expected } = fixture(false);
  const old = await select(source, { antialias: false });
  const result = await select(source, { captureStages: true });
  let oldError = 0, newError = 0, pairs = 0;
  for (let y = 13; y <= 40; y++) {
    const edge = 26 + Math.floor(y * .38);
    for (let x = edge; x <= edge + 1; x++) {
      const p = at(x, y);
      if (!expected[p]) continue;
      oldError += Math.abs(old.weights[p] - expected[p]);
      newError += Math.abs(result.weights[p] - expected[p]);
      pairs++;
    }
  }
  console.log('Soft diagonal coverage MAE', { raw: oldError / pairs, final: newError / pairs, pairs });
  assert.ok(newError < oldError * .55, 'continuous coverage follows the original mixed-pixel edge');
  assert.deepEqual(result.stages.repaired, old.weights, 'captured post-repair weights precede antialiasing');
  assert.equal(result.count, result.weights.filter(Boolean).length);
  assert.equal(result.weights[at(4, 24)], 255, 'point and thin extension stay intact');
  assert.equal(result.weights[at(17, 29)], 0, 'real opening stays empty');
  const mapped = source.slice();
  const swatch = [199, 70, 102];
  C.selectiveColorTransfer(mapped, W, H, result, target, '#C74666', { mode: 'color-filter', originalData: source });
  let edgeError = 0, edgeSamples = 0;
  for (let y = 13; y <= 40; y++) {
    const edge = 26 + Math.floor(y * .38);
    for (let x = edge; x <= edge + 1; x++) {
      const p = at(x, y), weight = result.weights[p];
      if (!weight || weight === 255) continue;
      for (let c = 0; c < 3; c++) {
        const expectedColor = source[p * 4 + c] + weight / 255 * (swatch[c] - paint[c]);
        edgeError += Math.abs(mapped[p * 4 + c] - expectedColor);
      }
      assert.equal(mapped[p * 4 + 3], source[p * 4 + 3]);
      edgeSamples++;
    }
  }
  console.log('Soft diagonal edge composition RGB MAE', { mae: edgeError / (3 * edgeSamples), pixels: edgeSamples });
  assert.ok(edgeSamples >= 30);
  // The filter's perceptual ramp is not the retired linear paint ramp.
  assert.ok(edgeError / (3 * edgeSamples) < 8.3, 'mixed edge stays within the established filter RGB error');
  for (let p = 0; p < expected.length; p++) {
    if (!expected[p]) {
      assert.equal(result.weights[p], 0, 'no weight on definite background');
      assert.deepEqual(mapped.subarray(p * 4, p * 4 + 4), source.subarray(p * 4, p * 4 + 4));
    }
  }
  const hard = fixture(true);
  assert.deepEqual((await select(hard.source)).weights, hard.expected, 'a sharp edge and tip stay sharp');
  const rimSource = new Uint8ClampedArray(W * H * 4);
  const neutral = { r: 105, g: 105, b: 105 };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const onPaint = y >= 8 && y < 46 && x >= 8 && x <= 36;
    const level = onPaint ? 105 + Math.max(0, (x - 23) * 3) : 22;
    rimSource.set([level, level, level, 255], at(x, y) * 4);
  }
  const rim = await select(rimSource, { target: neutral, seeds: [{ ...seed, target: neutral }], tolerance: 20, captureStages: true });
  assert.equal(rim.stages.repaired[at(36, 24)], 0, 'the ordinary tonal band stops one pixel inside the silhouette');
  assert.equal(rim.weights[at(36, 24)], 255, 'a confirmed unmixed border stays full strength');
  assert.equal(rim.weights[at(37, 24)], 0, 'the visible silhouette remains a hard limit');
  const darkBackdrop = fixture(false, [16, 17, 19]);
  const darkExterior = await select(darkBackdrop.source);
  const xEdge = 26 + Math.floor(24 * .38);
  assert.ok(darkExterior.weights[at(xEdge + 1, 24)] > 0, 'recover real mixed paint at a coherent dark silhouette');
  assert.equal(darkExterior.weights[at(xEdge + 2, 24)], 0, 'leave pure dark exterior pixels alone');
  const coloredFrame = fixture(false, [65, 22, 31], [113, 85, 99]);
  const frameReference = { r: 113, g: 85, b: 99 };
  const frameResult = await select(coloredFrame.source, {
    tolerance: 10, coverage: 0, target: frameReference, seeds: [{ ...seed, target: frameReference }]
  });
  assert.equal(frameResult.weights[at(xEdge + 1, 24)], 0, 'do not recover a stronger exterior pigment carrying reflected paint light');

  const darkBorder = fixture(false, [16, 17, 19]);
  // Put paint on the other side of the short dark run. It is now a narrow
  // panel line rather than an extended exterior behind an antialiased rim.
  for (let y = 9; y < 46; y++) {
    const edge = 26 + Math.floor(y * .38);
    for (let x = edge + 4; x < W - 6; x++) darkBorder.source.set([...paint, 255], at(x, y) * 4);
  }
  const darkCore = await select(darkBorder.source, { antialias: false });
  const darkResult = await select(darkBorder.source);
  let darkOutside = 0, darkAdded = 0;
  for (let y = 13; y <= 40; y++) {
    const edge = 26 + Math.floor(y * .38);
    for (let x = edge; x <= edge + 1; x++) {
      const p = at(x, y);
      if (darkCore.weights[p]) continue;
      darkOutside++;
      if (darkResult.weights[p]) darkAdded++;
    }
  }
  assert.ok(darkOutside > 20, 'dark border has unselected transition samples');
  assert.equal(darkAdded, 0, 'do not extend onto a dark border that can be a printed marking or panel line');
  const roi = new Uint8Array(W * H).fill(1), exclude = new Uint8Array(W * H);
  const outside = at(35, 24), excluded = at(35, 25);
  roi[outside] = 0; exclude[excluded] = 1;
  const protectedMask = await select(source, { restrict: true, regionMask: roi, exclusionMask: exclude, edgeExpand: 2 });
  assert.equal(protectedMask.weights[outside], 0, 'drawn boundary is hard');
  assert.equal(protectedMask.weights[excluded], 0, 'manually excluded area is hard');
  // Quantised diagonal profiles from a bright rim and two planar shades.
  // Use the public selection entry point and check its stored edge samples.
  const shapeW = 100, shapeH = 85, edge = y => 34 + Math.floor(y * .3);
  const index = (x, y) => y * shapeW + x, probe = index(edge(35), 35);
  const graySeed = (x, value) => ({ x, y: 30, target: { r: value, g: value, b: value } });
  for (const profile of ['rim', 'clipped', 'ringing', 'fold', 'seam']) {
    const image = new Uint8ClampedArray(shapeW * shapeH * 4);
    for (let y = 0; y < shapeH; y++) for (let x = 0; x < shapeW; x++) {
      const d = x - edge(y);
      let value = 32;
      if (y > 7 && y < 76 && x >= 7 && x < 91) {
        if (profile === 'ringing') value = d < 0 ? 210 : d === 0 ? 244 : d === 1 ? 53 : d === 2 ? 64 : 32;
        else if (profile === 'clipped') value = d < 0 ? 210 : d === 0 ? 255 : d === 1 ? 177 : 32;
        else if (profile === 'rim') value = d < 0 ? 210 : d === 0 ? 244 : d === 1 ? 177 : 32;
        else value = d < 0 ? 195 : d > 0 ? 133 : profile === 'seam' ? 83 : 163;
      }
      image.set([value, value, value, 255], index(x, y) * 4);
    }
    const left = graySeed(20, ['rim', 'clipped', 'ringing'].includes(profile) ? 210 : 195), right = graySeed(80, 133);
    const run = seeds => C.buildConnectedSelectionAsync(image, shapeW, shapeH, {
      target: left.target, seeds, localBoundaryModel: true, allowGradualShading: true, autoEdgeBand: true
    });
    const oneFace = await run([left]);
    if (profile === 'rim') {
      assert.equal(oneFace.weights[probe], 255, 'unmixed rim highlight retains full paint coverage');
      assert.equal(oneFace.weights[probe + 1], 174, 'mixture uses the bright rim as the original foreground');
      assert.equal(oneFace.edgeSamples[probe + 1] & 0xFFFFFF, 0xF4F4F4);
      assert.equal(oneFace.weights[probe + 2], 0);
    } else if (profile === 'clipped') {
      assert.equal(oneFace.weights[probe], 0, 'clipped neutral glint at the apex stays untouched');
      assert.equal(oneFace.weights[probe + 1], Math.round(255 * (177 - 32) / (255 - 32)),
        'a neighbouring mixed sample keeps its fractional coverage');
      assert.equal(oneFace.weights[probe + 2], 0);
    } else if (profile === 'ringing') {
      assert.equal(oneFace.weights[probe + 1], 0, 'a later rebound may not write coverage into the earlier dark sample');
      assert.equal(oneFace.weights[probe + 2], 0, 'the rebound lacks a continuous paint contribution');
    } else {
      const bothFaces = await run([left, right]);
      assert.equal(oneFace.weights[probe], profile === 'seam' ? 0 : 123, 'one face contributes only its share');
      assert.equal(oneFace.weights[probe + 3], 0, 'terminal coverage cannot select the other plane');
      assert.equal(bothFaces.weights[probe], profile === 'seam' ? 0 : 255, 'a true groove stays protected between two selected faces');
    }
  }

  // Both edges of a photographed raised stripe carry the same tint. A
  // dark engraving, clipped glint and printed stripe have different profiles.
  const profiles = {
    crest: [192, 199, 208, 220, 224, 218, 209, 198, 190],
    groove: [195, 195, 187, 121, 69, 110, 166, 190, 195],
    metal: [195, 195, 198, 242, 255, 251, 201, 195, 195],
    decal: [195, 195, 195, 225, 225, 225, 195, 195, 195]
  };
  const stripeW = 96, stripeH = 80, crestRow = x => 25 + Math.floor(x * .33);
  const stripePixel = (x, offset) => (crestRow(x) + offset) * stripeW + x;
  for (const [name, tones] of Object.entries(profiles)) {
    const image = new Uint8ClampedArray(stripeW * stripeH * 4);
    for (let y = 0; y < stripeH; y++) for (let x = 0; x < stripeW; x++) {
      const d = y - crestRow(x), g = tones[Math.max(0, Math.min(8, d + 4))];
      const exterior = x < 6 || x > stripeW - 7 || y < 6 || y > stripeH - 7;
      let rgb = [g - 22, g, g + 5];
      if (exterior) rgb = [30, 30, 30];
      else if (name === 'metal' && g >= 250) rgb = [g, g, g];
      else if (name === 'decal' && g === 225) rgb = [206, 114, 52];
      image.set([...rgb, 255], (y * stripeW + x) * 4);
    }
    const swatch = { r: tones[0] - 22, g: tones[0], b: tones[0] + 5 };
    const first = { x: 16, y: 12, target: swatch }, other = { x: 60, y: 66, target: swatch };
    const pick = (seeds, opts = {}) => C.buildConnectedSelectionAsync(image, stripeW, stripeH, {
      target: swatch, seeds, tolerance: 40, coverage: 70, scope: 'local', autoEdgeBand: true,
      allowGradualShading: true, localBoundaryModel: true, captureStages: true, ...opts
    });
    for (const seeds of [[first], [first, other]]) {
      const selection = await pick(seeds);
      let missedCrest = 0;
      for (let x = 27; x <= 61; x++) {
        if (name === 'crest') {
          if (!selection.stages.repaired[stripePixel(x, 0)]) missedCrest++;
          for (let d = -3; d <= 3; d++) assert.equal(selection.weights[stripePixel(x, d)], 255);
        } else {
          assert.equal(selection.weights[stripePixel(x, 0)], 0, name + ' centre stays protected');
        }
      }
      if (name === 'crest') assert.ok(missedCrest >= 10, 'the fixture includes a real interruption');
    }
    if (name === 'crest') {
      const exclusionMask = new Uint8Array(stripeW * stripeH);
      const excluded = stripePixel(40, 0), transparent = stripePixel(45, 0);
      exclusionMask[excluded] = 1;
      image[transparent * 4 + 3] = 0;
      const clipped = await pick([first, other], { exclusionMask });
      assert.equal(clipped.weights[excluded], 0);
      assert.equal(clipped.weights[transparent], 0);
    }
  }
  console.log('Contour coverage PASS: mixed edge, crisp edge, pointed tip, opening, transparency, ROI and exclusion');
})().catch(error => { console.error(error); process.exitCode = 1; });
