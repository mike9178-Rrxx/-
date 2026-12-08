const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const C = globalThis.ColorRangeRecolor;
const W = 31, H = 13;
const swatch = '#6C737D';
const target = [108, 115, 125];
const rgba = (data, p) => Array.from(data.subarray(p * 4, p * 4 + 4));
const luminance = (p) => .299 * p[0] + .587 * p[1] + .114 * p[2];
const distance = (p) => Math.hypot(...target.map((v, i) => p[i] - v));
const at = (x, y = 6) => y * W + x;

function fixture() {
  const original = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H);
  const offsets = [-40, -28, -16, -8, -4, 0, 4, 8, 16, 28, 40];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const left = x >= 1 && x <= 11 && y >= 1 && y <= 11;
    const right = x >= 17 && x <= 27 && y >= 1 && y <= 11;
    const level = left ? 52 + offsets[x - 1] : right ? 178 + offsets[x - 17] : 17;
    original.set(left ? [level - 2, level, level + 6, 255] : [level, level, level, 255], at(x, y) * 4);
    weights[at(x, y)] = left || right ? 255 : 0;
  }
  const protectedAlpha = at(4, 4), soft = at(12), previous = at(15);
  original[protectedAlpha * 4 + 3] = 7;
  weights[soft] = 64;
  const base = original.slice();
  base.set([125, 24, 35, 255], previous * 4);
  return { original, weights, base, protectedAlpha, soft, previous };
}

async function main() {
  const { original, weights, base, protectedAlpha, soft, previous } = fixture();
  const brightFirst = base.slice();
  C.selectiveColorTransfer(brightFirst, W, H, weights, '#B2B2B2', swatch,
    { mode: 'paint', originalData: original, paintReferenceY: 178 });
  const oldMidpoint = rgba(brightFirst, at(6));
  assert.ok(distance(oldMidpoint) > 70, 'legacy shared light reference reproduces the dark armor issue');
  console.log('Legacy mapping baseline, full weight: dark midpoint', oldMidpoint.slice(0, 3),
    'light midpoint', rgba(brightFirst, at(22)).slice(0, 3));

  const refs = C.buildPaintReferencesAsync
    ? await C.buildPaintReferencesAsync(original, W, H, weights) : undefined;
  const options = { mode: 'paint', originalData: original, paintReferenceY: 178, paintReferences: refs };
  const output = base.slice();
  C.selectiveColorTransfer(output, W, H, weights, '#B2B2B2', swatch, options);
  assert.ok(distance(rgba(output, at(6))) <= 2, 'dark painted midpoint matches the selected swatch at full weight');
  assert.ok(distance(rgba(output, at(22))) <= 2, 'light painted midpoint matches the same swatch at full weight');
  assert.ok(Math.abs(luminance(rgba(output, at(6))) - luminance(rgba(output, at(22)))) <= 1);
  for (const xs of [[3, 4, 5, 6, 7, 8, 9], [19, 20, 21, 22, 23, 24, 25]]) {
    const levels = xs.map(x => luminance(rgba(output, at(x))));
    assert.ok(levels.every((y, i) => !i || y > levels[i - 1]), 'shadows and highlights retain their ordered texture');
    assert.ok(levels[3] - levels[0] >= 10 && levels[6] - levels[3] >= 10);
  }
  for (let p = 0; p < weights.length; p++) {
    if (!weights[p] || p === protectedAlpha) assert.deepEqual(rgba(output, p), rgba(base, p));
    assert.equal(output[p * 4 + 3], base[p * 4 + 3]);
  }
  assert.deepEqual(rgba(output, previous), [125, 24, 35, 255]);
  assert.ok(distance(rgba(output, soft)) < distance(rgba(base, soft)), 'partial weight still mixes the original edge');
  const repeated = output.slice();
  const result = C.selectiveColorTransfer(repeated, W, H, weights, '#707070', swatch, { ...options, coverage: 100 });
  assert.equal(result.count, 0, 'same final mask and swatch do not repaint differently on subsequent passes');
  assert.deepEqual(repeated, output);

  const sliced = base.slice();
  for (let from = 0; from < weights.length; from += W) {
    C.selectiveColorTransfer(sliced.subarray(from * 4, (from + W) * 4), W, 1,
      weights.subarray(from, from + W), '#B2B2B2', swatch, {
        ...options, originalData: original.subarray(from * 4, (from + W) * 4), paintReferences: refs.subarray(from, from + W)
      });
  }
  assert.deepEqual(sliced, output, 'sliced preview uses the same per-face mapping as Apply');

  const separately = base.slice();
  for (const left of [false, true]) {
    const local = weights.map((weight, p) => (p % W < 15) === left ? weight : 0);
    const localRefs = await C.buildPaintReferencesAsync(original, W, H, local);
    C.selectiveColorTransfer(separately, W, H, local, '#B2B2B2', swatch,
      { ...options, paintReferences: localRefs });
  }
  assert.deepEqual(separately, output, 'separate light-then-dark applications match a simultaneous repaint');
  const luminanceBase = base.slice(), luminanceWithFaces = base.slice();
  C.selectiveColorTransfer(luminanceBase, W, H, weights, '#B2B2B2', swatch, { mode: 'luminance' });
  C.selectiveColorTransfer(luminanceWithFaces, W, H, weights, '#B2B2B2', swatch,
    { mode: 'luminance', paintReferences: refs });
  assert.deepEqual(luminanceWithFaces, luminanceBase, 'equal-luminance edits retain the existing mapping');

  const touching = Uint8ClampedArray.from({ length: 12 * 5 * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : Math.floor(i / 4) % 12 < 6 ? 38 : 181);
  const automatic = await C.buildConnectedSelectionAsync(touching, 12, 5, {
    target: '#262626', tolerance: 0, coverage: 0,
    seeds: [{x: 2, y: 2, target: '#262626'}, {x: 9, y: 2, target: '#B5B5B5'}]
  });
  assert.equal(automatic.diagnostics.componentCount, 1, 'the two clearly chosen faces touch in the final mask');
  assert.ok(automatic.faceIds[0] && automatic.faceIds[11] && automatic.faceIds[0] !== automatic.faceIds[11]);
  const ids = automatic.faceIds.slice();
  ids[5] = 0; // A manually added pixel alongside the first face.
  const touchingRefs = await C.buildPaintReferencesAsync(touching, 12, 5, automatic.weights, { faceIds: ids });
  assert.equal(touchingRefs[0], 38 * 256);
  assert.equal(touchingRefs[11], 181 * 256);
  const paint = touching.slice();
  C.selectiveColorTransfer(paint, 12, 5, automatic.weights, '#262626', swatch,
    { mode: 'paint', originalData: touching, paintReferences: touchingRefs });
  assert.deepEqual(rgba(paint, 0), [...target, 255]);
  assert.deepEqual(rgba(paint, 11), [...target, 255]);

  const black = Uint8ClampedArray.of(0, 0, 0, 255);
  const blackWeights = Uint8Array.of(255);
  const blackRefs = await C.buildPaintReferencesAsync(black, 1, 1, blackWeights);
  assert.equal(blackRefs[0], 0);
  C.selectiveColorTransfer(black, 1, 1, blackWeights, '#B2B2B2', swatch,
    { mode: 'paint', paintReferences: blackRefs });
  assert.deepEqual([...black], [...target, 255], 'zero luminance is a valid local midpoint');

  let stopped = false;
  const pending = C.buildPaintReferencesAsync(new Uint8ClampedArray(300 * 300 * 4).fill(255),
    300, 300, new Uint8Array(300 * 300).fill(255), { isCancelled: () => stopped });
  setTimeout(() => { stopped = true; }, 0);
  assert.equal(await pending, null, 'reference calculation yields to cancellation');
  console.log('Face paint mapping PASS, full-weight dark/light', rgba(output, at(6)).slice(0, 3), rgba(output, at(22)).slice(0, 3));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
