'use strict';

const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
require('../js/photo-hd-export.js');

const W = 29, H = 27, rim = 8;
const source = new Uint8ClampedArray(W * H * 4), coverage = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const p = y * W + x, f = 225 - y * 4;
  const weight = coverage[p] = x < rim ? 0 : x === rim ? 206 : 255;
  const rgb = [f - 5, f, f + 6].map((v, c) => Math.round([28, 32, 34][c] + (v - [28, 32, 34][c]) * weight / 255));
  if (x === rim && y === 10) { rgb[0] -= 12; rgb[2] += 19; }
  source.set([...rgb, 255], p * 4);
}

const target = 0xbabfc7, swatch = 0x354584, filterExposure = -23;
const work = { W, H, original: source, coverage, target, swatch, filterExposure, mode: 'color-filter' };
const preview = source.slice();
ColorRangeRecolor.selectiveColorTransfer(source, W, H, { weights: coverage, surfaceWeights: coverage },
  target, swatch, { mode: 'color-filter', referenceSpace: 'photo', originalData: source, filterExposure, out: preview });
const one = PhotoHDExport.renderStrip(source, W, H, 0, 0, H, work);
assert.deepEqual(one, preview, 'using the same source dimensions and mask matches the actual filter');

const striped = new Uint8ClampedArray(source.length);
for (let start = 0; start < H; start += 9) {
  const end = Math.min(H, start + 9), readTop = Math.max(0, start - 6);
  const pixels = source.subarray(readTop * W * 4, Math.min(H, end + 6) * W * 4);
  striped.set(PhotoHDExport.renderStrip(pixels, W, H, readTop, start, end, work), start * W * 4);
}
assert.deepEqual(striped, one, 'a partial-coverage reflection remains the same across strip boundaries');

const revised = preview.slice(), repair = 12 * W + rim;
revised.set(source.subarray(repair * 4, repair * 4 + 4), repair * 4);
const corrected = PhotoHDExport.renderStrip(source, W, H, 0, 0, H, { ...work, replay: preview, painted: revised });
assert.deepEqual(corrected, revised, 'old-to-current replay difference preserves an exact baked correction at working resolution');

const baked = { W, H, original: source, painted: revised, coverage, mode: 'baked' };
assert.deepEqual(PhotoHDExport.renderStrip(source, W, H, 0, 0, H, baked), revised, 'legacy baked pixels are not recolored by the new filter');
const width = 2 * W, height = 2 * H, double = bytes => {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = ((y >> 1) * W + (x >> 1)) * 4;
    out.set(bytes.subarray(p, p + 4), (y * width + x) * 4);
  }
  return out;
};
const actualNative = PhotoHDExport.renderStrip(double(source), width, height, 0, 0, height, baked);
assert.deepEqual(actualNative, double(revised), 'legacy work-space changes project to the native source without changing unpainted pixels');
console.log('Photo HD: filter/strip equality, baked correction, and 2x legacy color/neighbor preservation PASS.');
