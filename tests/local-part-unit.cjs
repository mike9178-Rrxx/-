const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const { buildConnectedSelectionAsync } = globalThis.ColorRangeRecolor;

function image(W, H, toneAt) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tone = toneAt(x, y);
      data.set([tone, tone, tone + 2, 255], (y * W + x) * 4);
    }
  }
  return { W, H, data };
}

function seed(fixture, x, y) {
  const i = (y * fixture.W + x) * 4;
  return { x, y, target: { r: fixture.data[i], g: fixture.data[i + 1], b: fixture.data[i + 2] } };
}

function pick(fixture, seeds, options = {}) {
  return buildConnectedSelectionAsync(fixture.data, fixture.W, fixture.H, {
    target: seeds[0].target, seeds, tolerance: 40, coverage: 70, edgeExpand: 0, ...options
  });
}

function weight(fixture, result, x, y) {
  return result.weights[y * fixture.W + x];
}

(async () => {
  // Gray backdrop and a smoothly lit skirt share the requested color tolerance.
  // The low-contrast edge on the right tapers over several pixels.
  const skirt = image(160, 128, (x, y) => {
    if (x >= 30 && x <= 83 && y >= 22 && y <= 103) return 156 - (x - 30) * .37;
    if (x >= 84 && x <= 88 && y >= 22 && y <= 103) return 132 - (x - 84) * 4.2;
    return 109 + Math.floor(y / 22) + (x * 7 + y * 11) % 5 - 2;
  });
  for (const edgeExpand of [0, 1, 2]) {
    const result = await pick(skirt, [seed(skirt, 40, 48)], { edgeExpand });
    assert.equal(weight(skirt, result, 136, 65), 0, 'tapered silhouette does not open into the broad background');
    assert.ok(weight(skirt, result, 81, 65), 'gradual skirt shadow stays connected');
    assert.ok(result.limited, 'the protected background crossing requests confirmation');
  }

  // A long legitimate part that already touches two image edges must remain
  // selected all the way to the crop. Its local shadow is a smooth ramp.
  const cropped = image(160, 128, (x, y) => {
    if (x < 110 && y < 103) return 176 - x * .27;
    return 69;
  });
  const largePart = await pick(cropped, [seed(cropped, 43, 37)]);
  assert.equal(largePart.count, 110 * 103, 'crop contact is not a pixel cap or border exclusion');
  assert.equal(weight(cropped, largePart, 109, 100), 255);
  assert.equal(weight(cropped, largePart, 120, 100), 0);

  // Two genuinely thick lobes meet through a one-pixel route of the same
  // RGB. Its width, not the area of the part, provides the uncertain boundary.
  const neck = image(192, 120, (x, y) => {
    const local = x >= 20 && x <= 56 && y >= 29 && y <= 78;
    const far = x >= 104 && x <= 172 && y >= 16 && y <= 103;
    const bridge = y === 52 && x > 56 && x < 104;
    return local || far || bridge ? 158 : 68;
  });
  const nearSeed = seed(neck, 33, 46);
  for (const options of [{}, { tolerance: 100, coverage: 100, edgeExpand: 2 }]) {
    const local = await pick(neck, [nearSeed], options);
    assert.equal(weight(neck, local, 54, 60), 255, 'keep the confident local face');
    assert.equal(weight(neck, local, 73, 52), 0, 'repair cannot use a rejected bridge');
    assert.equal(weight(neck, local, 147, 60), 0, 'do not jump to the second thick lobe');
    assert.ok(local.limited);
  }

  // Where the frame gives no visual contour at all, preserve just the known
  // point. An explicit ROI supplies the missing boundary even at equal RGB.
  const plain = image(96, 72, () => 150);
  const plainSeed = seed(plain, 46, 34);
  for (const tolerance of [0, 40, 100]) {
    const ambiguous = await pick(plain, [plainSeed], { tolerance, edgeExpand: 2 });
    assert.equal(ambiguous.count, 1, 'an exact color match does not supply a missing contour');
    assert.ok(ambiguous.limited);
  }
  const regionMask = new Uint8Array(plain.W * plain.H);
  for (let y = 19; y < 57; y++) regionMask.fill(1, y * plain.W + 25, y * plain.W + 61);
  const bounded = await pick(plain, [plainSeed], { restrict: true, regionMask, edgeExpand: 2 });
  assert.equal(bounded.count, 38 * 36);
  assert.ok(bounded.weights.every((w, p) => !!w === !!regionMask[p]), 'the explicit ROI is the write boundary');

  // Two panels meet at a narrow, softened fold. A tap stays on its side;
  // an explicit second seed may add the other plane without the fold itself.
  const touching = image(140, 104, (x, y) => {
    if (x < 25 || x > 114 || y < 21 || y > 83) return 65;
    if (x === 68 || x === 72) return 154;
    if (x === 69 || x === 71) return 147;
    if (x === 70) return 142;
    return x < 68 ? 162 : 160;
  });
  const a = seed(touching, 44, 45), b = seed(touching, 101, 45);
  for (const edgeExpand of [0, 1, 2]) {
    const left = await pick(touching, [a], { edgeExpand });
    const right = await pick(touching, [b], { edgeExpand });
    assert.equal(weight(touching, left, 101, 45), 0, 'single tap stops at the softened fold');
    assert.equal(weight(touching, right, 44, 45), 0, 'fold stops from both sides');
    const union = await pick(touching, [a, b], { edgeExpand });
    for (let p = 0; p < union.weights.length; p++) {
      assert.equal(union.weights[p], Math.max(left.weights[p], right.weights[p]), 'Shift is the union of independent picks');
    }
    assert.equal(weight(touching, union, 70, 45), 0, 'Shift does not paint the connecting fold');
  }

  console.log('Local part: broad backdrop, cropped part, smooth shadow, narrow bridge, same-color ROI, soft fold and Shift union PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
