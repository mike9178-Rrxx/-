const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const { buildPaintReferencesAsync } = globalThis.ColorRangeRecolor;

async function repairSharesReference() {
  const W = 27, H = 7;
  const at = (x, y = 3) => y * W + x;
  const pixels = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dark = x >= 1 && x <= 6 && y >= 1 && y <= 5;
    const light = x >= 15 && x <= 20 && y >= 1 && y <= 5;
    const level = dark ? 35 : light ? 180 : 106;
    pixels.set([level, level, level, 255], at(x, y) * 4);
    if (dark || light) weights[at(x, y)] = 255;
  }
  pixels.set([46, 46, 46, 255], at(3) * 4);
  const references = await buildPaintReferencesAsync(pixels, W, H, weights);
  const edited = weights.slice();
  for (let x = 2; x <= 4; x++) for (let y = 2; y <= 4; y++) edited[at(x, y)] = 0;
  edited[at(3)] = 255; // Re-add the center, leaving the erased ring around it.
  for (let x = 7; x <= 14; x++) edited[at(x)] = 255;
  edited[at(24)] = 255;
  const repaired = await buildPaintReferencesAsync(pixels, W, H, edited, { automatic: { weights, references } });
  assert.equal(repaired[at(3)], 35 * 256, 'an original pixel keeps its face anchor when re-added across a gap');
  assert.equal(repaired[at(8)], 35 * 256, 'added pixels extend the neighboring dark face');
  assert.equal(repaired[at(13)], 180 * 256, 'the other end of the brush reaches the light face');
  assert.equal(repaired[at(24)], 106 * 256, 'an unrelated island gets its own anchor');
  assert.equal(repaired[at(2)], 0, 'the erased ring contributes no written reference');

  const black = new Uint8ClampedArray([0, 0, 0, 255, 18, 18, 18, 255]);
  const blackMask = Uint8Array.of(255, 0);
  const blackRefs = await buildPaintReferencesAsync(black, 2, 1, blackMask);
  const blackEdited = await buildPaintReferencesAsync(black, 2, 1, Uint8Array.of(255, 255), {
    automatic: { weights: blackMask, references: blackRefs }
  });
  assert.deepEqual([...blackEdited], [0, 0], 'a real zero-luma anchor also propagates');
}

async function trustedInteriorRejectsOutliers() {
  const W = 7, H = 7;
  const pixels = new Uint8ClampedArray(W * H * 4);
  const tones = [0, 0, 0, 0, 30, 30, 30, 97, 97, 97, 99, 99, 99, 101, 101, 101,
    103, 103, 103, 105, 105, 105, 105, 105, 105];
  let i = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const tone = x > 0 && x < W - 1 && y > 0 && y < H - 1 ? tones[i++] : 255;
    pixels.set([tone, tone, tone, 255], (y * W + x) * 4);
  }
  const refs = await buildPaintReferencesAsync(pixels, W, H, new Uint8Array(W * H).fill(255));
  assert.equal(refs[24], 102 * 256, 'the anchor ignores the rim, clipped black and extreme low outliers');
}

async function clippedContactSharesReference() {
  const W = 64, H = 20;
  const at = (x, y = 10) => y * W + x;
  const pixels = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H).fill(255), faces = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = at(x, y);
    const light = x >= 32;
    const value = light ? Math.min(255, 233 + (x - 32) * 2) : Math.max(135, 231 - (31 - x) * 10);
    const tint = light ? 0 : Math.min(19, 2 + (31 - x) * 2);
    pixels.set([value + tint, value, value + tint * .8, 255], p * 4);
    faces[p] = light ? 2 : 1;
  }
  const lightOnly = weights.map((w, p) => faces[p] === 2 ? w : 0);
  const first = await buildPaintReferencesAsync(pixels, W, H, lightOnly);
  const combined = await buildPaintReferencesAsync(pixels, W, H, weights, { faceIds: faces });
  assert.ok(first[at(46)] / 256 >= 235 && first[at(46)] / 256 <= 250, 'use supported unclipped paint to anchor the bright region');
  assert.equal(combined[at(12)], first[at(46)], 'a continuously joined shadow inherits the supported bright reference');
  assert.equal(combined[at(46)], first[at(46)], 'adding the shadow keeps the primary paint reference');

  const hardEdge = pixels.slice();
  for (let y = 0; y < H; y++) for (let x = 0; x < 32; x++) hardEdge.set([154, 135, 150, 255], at(x, y) * 4);
  const separate = await buildPaintReferencesAsync(hardEdge, W, H, weights, { faceIds: faces });
  assert.notEqual(separate[at(31)], separate[at(32)], 'a sharp material seam keeps separate references');
}

async function reflectedTintKeepsOneReference() {
  const W = 68, H = 20;
  const at = (x, y = 10) => y * W + x;
  const pixels = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H).fill(255), faces = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = at(x, y);
    const tone = Math.max(112, Math.min(236, 208 - (x - 32) * 7));
    const bounce = Math.max(0, Math.min(42, (x - 32) * 3));
    pixels.set([tone + bounce, tone, tone + bounce * .48 + 3, 255], p * 4);
    faces[p] = x < 32 ? 1 : 2;
  }
  const refs = await buildPaintReferencesAsync(pixels, W, H, weights, { faceIds: faces });
  assert.equal(refs[at(31)], refs[at(32)], 'reflected light can change the face tint without dividing a continuous paint ramp');

  const incomplete = weights.map((weight, p) => p % W >= 29 && p % W <= 35 ? 0 : weight);
  const automaticReferences = await buildPaintReferencesAsync(pixels, W, H, incomplete, { faceIds: faces });
  assert.notEqual(automaticReferences[at(25)], automaticReferences[at(38)], 'an unconfirmed gap does not merge paint references');
  const brushed = await buildPaintReferencesAsync(pixels, W, H, weights, {
    automatic: { weights: incomplete, references: automaticReferences, faceIds: faces }
  });
  assert.equal(brushed[at(25)], brushed[at(38)], 'a confirmed brush bridge shares the continuous source paint reference');

  const seamed = pixels.slice();
  for (let y = 0; y < H; y++) for (let x = 32; x < W; x++) seamed.set([154, 112, 135, 255], at(x, y) * 4);
  const separate = await buildPaintReferencesAsync(seamed, W, H, weights, { faceIds: faces });
  assert.notEqual(separate[at(31)], separate[at(32)], 'a material step with flat flanks keeps separate references');
  for (let y = 7; y <= 9; y++) for (let x = 32; x <= 35; x++) {
    const k = 4 * at(x, y);
    seamed.set(pixels.subarray(k, k + 4), k);
  }
  const glints = await buildPaintReferencesAsync(seamed, W, H, weights, { faceIds: faces });
  assert.notEqual(glints[at(31)], glints[at(32)], 'a few smooth glint contacts do not erase adjacent material boundaries');
}

Promise.all([repairSharesReference(), trustedInteriorRejectsOutliers(), clippedContactSharesReference(), reflectedTintKeepsOneReference()]).then(() => {
  console.log('Paint reference repair PASS: restored pixels, nearby scopes, isolated islands, trusted midtones and clipped reflections');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
