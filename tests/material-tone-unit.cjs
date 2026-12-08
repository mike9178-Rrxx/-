const assert = require('node:assert/strict');
const baseline = process.argv.includes('--baseline');
require(baseline ? './material-tone-fixtures/before-recolor.cjs' : '../js/color-range-recolor.js');

const C = globalThis.ColorRangeRecolor;
const W = 42, H = 16;
const at = (x, y = 7) => y * W + x;
const levels = [208, 208, 208, 209, 209, 209, 208, 206, 204, 202, 197, 191,
  182, 172, 161, 151, 142, 138, 134, 131, 122, 110, 99, 94, 91, 88];
const swatch = '#8357AA';
const luminance = (r, g, b) => .299 * r + .587 * g + .114 * b;
function tone(data, p) { return luminance(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]); }

function fixture() {
  const data = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H);
  const faceIds = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = at(x, y);
    let level = 46;
    let color = [46, 49, 46, 255];
    if (y >= 2 && y <= 12) {
      if (x >= 2 && x <= 29) {
        level = levels[Math.min(x - 2, levels.length - 1)] - (y % 3);
        color = [level - 2, level, level + 4, 255];
        if (x <= 27) {
          faceIds[p] = x <= 15 ? 1 : x <= 21 ? 2 : 3;
          weights[p] = 255;
        }
      }
      if (x >= 32 && x <= 39) {
        color = [40, 106, 161, 255];
        faceIds[p] = 4;
        weights[p] = 255;
      }
    }
    data.set(color, p * 4);
  }
  return { data, weights, faceIds };
}

function render(data, weights, references) {
  const result = data.slice();
  C.selectiveColorTransfer(result, W, H, weights, '#D0D0D4', swatch,
    { mode: 'paint', originalData: data, paintReferences: references });
  return result;
}

(async () => {
  const { data, weights, faceIds } = fixture();
  const references = await C.buildPaintReferencesAsync(data, W, H, weights, { faceIds });
  const result = render(data, weights, references);
  const points = [5, 15, 16, 21, 22, 26, 36].map(x => {
    const p = at(x);
    return { x, y: 7, face: faceIds[p], weight: weights[p], input: +tone(data, p).toFixed(2),
      anchor: references[p] / 256, output: +tone(result, p).toFixed(2) };
  });
  console.log('Full-weight cross-face comparison', JSON.stringify(points));
  assert.ok(points.slice(1, 6).every((point, i) => point.output < points[i].output - 1),
    'a single source material keeps the top, bevel and shadow ordered across selected faces');
  assert.ok(points.slice(0, 6).every(point => point.anchor === points[0].anchor));
  assert.notEqual(points[6].anchor, points[0].anchor, 'nearby differently colored paint is independently anchored');

  const reversed = faceIds.map(id => id ? 5 - id : 0);
  const afterReordered = await C.buildPaintReferencesAsync(data, W, H, weights, { faceIds: reversed });
  assert.deepEqual(render(data, weights, afterReordered), result, 'owner numbering cannot change the final result');

  const supplemented = weights.slice();
  supplemented[at(29)] = 255; // Same-paint shadow, with a deliberately unpainted pixel at x28.
  const afterRepair = await C.buildPaintReferencesAsync(data, W, H, supplemented,
    { faceIds, automatic: { weights, references, faceIds } });
  const repair = render(data, supplemented, afterRepair);
  for (let p = 0; p < weights.length; p++) {
    if (!weights[p] && p !== at(29)) assert.deepEqual(repair.slice(p * 4, p * 4 + 4), data.slice(p * 4, p * 4 + 4));
    if (weights[p]) assert.deepEqual(repair.slice(p * 4, p * 4 + 4), result.slice(p * 4, p * 4 + 4),
      'a brush correction does not re-anchor existing paint');
  }
  assert.equal(afterRepair[at(29)], references[at(27)], 'the source supports inheriting an adjacent material across a one-pixel gap');

  const firstShade = new Uint8Array(W * H);
  for (let y = 4; y <= 9; y++) for (let x = 23; x <= 24; x++) firstShade[at(x, y)] = 255;
  const shadeReference = await C.buildPaintReferencesAsync(data, W, H, firstShade);
  const shadeOnly = render(data, firstShade, shadeReference);
  assert.ok(shadeReference[at(24)] / 256 >= 130, 'a small first pick can read its nearby original-color brightening ramp');
  assert.ok(tone(shadeOnly, at(24)) < tone(result, at(5)) - 12, 'a weakly supported occluded pick is not lifted straight to the paint card');
  assert.equal(shadeReference[at(22)], 0, 'source evidence does not paint outside the mask');
  const confined = await C.buildPaintReferencesAsync(data, W, H, firstShade, { regionMask: firstShade });
  assert.ok(confined[at(24)] / 256 < 115, 'a drawn limit gates the source context');

  const matteDark = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < firstShade.length; p++) matteDark.set([52, 54, 57, 255], p * 4);
  const matteReference = await C.buildPaintReferencesAsync(matteDark, W, H, firstShade);
  assert.equal(matteReference[at(24)], 54 * 256, 'a uniform genuinely dark paint keeps its own reference');
  console.log('First-pick anchor', { local: confined[at(24)] / 256, withSourceContext: shadeReference[at(24)] / 256,
    uniformDark: matteReference[at(24)] / 256 });
  console.log('Shared material tone PASS: order, independently colored neighbor, brush stability, bounded first-pick context, zero outside changes');
})().catch(error => { console.error(error); process.exitCode = 1; });
