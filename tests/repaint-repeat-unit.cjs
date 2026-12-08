const assert = require('node:assert/strict');
const path = require('node:path');
require(require.main === module && process.argv[2] ? path.resolve(process.argv[2]) : '../js/color-range-recolor.js');

const transfer = globalThis.ColorRangeRecolor.selectiveColorTransfer;
const original = Uint8ClampedArray.from([
  15, 37, 71, 255, 64, 115, 169, 255, 121, 144, 173, 255,
  136, 109, 92, 255, 32, 40, 54, 255, 82, 119, 172, 3
]);
const base = original.slice();
base.set([53, 93, 48], 4); // Deliberately painted beneath the new soft range.
base.set([14, 102, 85], 16); // An existing edit outside both selections.
const width = 6, target = '#4073A9', yellow = '#EAB928', purple = '#8049A9';
const weights = Uint8Array.of(255, 192, 66, 24, 0, 255);
const edges = new Uint32Array(width);
edges[2] = (66 << 24) | 0x4073a9;
const selection = { weights, edgeSamples: edges };
const pixel = (rgba, p) => rgba.slice(p * 4, p * 4 + 4);
const pack = (rgba, p) => (rgba[p * 4] << 16) | (rgba[p * 4 + 1] << 8) | rgba[p * 4 + 2];

for (const mode of ['paint', 'luminance']) {
  const options = { mode, coverage: 70, paintReferenceY: 111, originalData: mode === 'paint' ? original : null, collect: true };
  const render = (image, mask, color, opts = options) =>
    transfer(image, width, 1, mask, target, color, opts);
  const direct = base.slice(), repeated = base.slice();
  render(direct, selection, purple);
  const captureTint = { pairs: new Uint32Array(weights.filter(Boolean).length * 2), count: 0 };
  render(repeated, selection, yellow, { ...options, captureTint });
  const repeatOptions = { ...options, tintBase: mode === 'luminance' ? captureTint.pairs : null };
  const committedYellow = repeated.slice();
  const preview = repeated.slice();
  render(repeated, selection, purple, { ...repeatOptions, out: preview, collect: false });
  assert.deepEqual(repeated, committedYellow, mode + ' preview leaves committed yellow intact');
  const history = render(repeated, selection, purple, repeatOptions);
  const changed = Array.from(weights.keys()).filter(p => pack(direct, p) !== pack(repeated, p));
  console.log(mode, 'direct vs yellow then purple, differing pixels:', changed.length, '/', width);
  assert.deepEqual(changed, [], mode + ' reuses the initial surface at each weight');
  assert.deepEqual(preview, direct);
  assert.deepEqual(repeated, direct);
  for (const [i, p] of history.idx.entries()) {
    assert.equal(history.old[i], pack(committedYellow, p), 'undo restores yellow');
    assert.equal(history.new[i], pack(direct, p), 'redo restores purple');
  }
  assert.equal(render(repeated, selection, purple, repeatOptions).count, 0);

  // Only part of the first selection is explicitly selected the second time.
  const partial = { weights: Uint8Array.of(0, 192, 66, 0, 0, 255), edgeSamples: edges };
  const overlapped = committedYellow.slice();
  render(overlapped, partial, purple);
  for (const p of [0, 3]) assert.deepEqual(pixel(overlapped, p), pixel(committedYellow, p));
  for (const p of [1, 2]) {
    if (mode === 'paint') assert.deepEqual(pixel(overlapped, p), pixel(direct, p));
    else assert.notDeepEqual(pixel(overlapped, p), pixel(direct, p), 'a new tint range works on the committed underlay');
  }
  for (const p of [4, 5]) assert.deepEqual(pixel(overlapped, p), pixel(base, p));
}

// A cropped preview skips selected pixels before and after its span on every
// row. Its source indices must still address the correct prior RGB.
const W = 514, H = 4;
const tiledMask = Uint8Array.from({ length: W * H }, (_, p) => p % 5 === 0 ? 0 : 50 + p % 200);
const tiledBase = Uint8ClampedArray.from({ length: W * H * 4 }, (_, i) => i % 4 === 3 ? 255 : (7 * i) % 253);
const direct = tiledBase.slice(), yellowLayer = tiledBase.slice();
const opts = { mode: 'luminance', coverage: 70 };
const captureTint = { pairs: new Uint32Array(tiledMask.filter(Boolean).length * 2), count: 0 };
transfer(direct, W, H, tiledMask, target, purple, opts);
transfer(yellowLayer, W, H, tiledMask, target, yellow, { ...opts, captureTint });
const patchBounds = { x0: 256, x1: 511, y0: 1, y1: 3 };
const patch = new Uint8ClampedArray(256 * 3 * 4);
transfer(yellowLayer, W, H, tiledMask, target, purple, { ...opts, tintBase: captureTint.pairs, out: patch, patchBounds });
for (let y = 1; y <= 3; y++) assert.deepEqual(patch.subarray((y - 1) * 1024, y * 1024),
  direct.subarray((y * W + 256) * 4, (y * W + 512) * 4));
