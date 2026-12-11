const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const recolor = globalThis.ColorRangeRecolor;
const sample = [224, 223, 228, 255];
const shadow = [182, 181, 190, 255];
const gray = [175, 175, 175, 255];
const highlight = [245, 245, 248, 255];
const transparent = [224, 223, 228, 0];
const options = { target: '#E0DFE4', tolerance: 40, coverage: 70 };

function image(pixels) {
  return new Uint8ClampedArray(pixels.flat());
}

async function main() {
  const pixels = image([sample, [203, 202, 210, 255], shadow, gray, sample, transparent, sample]);
  const seeds = [{ x: 0, y: 0 }];
  const first = recolor.buildColorRangeMask(pixels, 7, 1, { ...options, seeds });
  assert.deepEqual([...first.weights].map(Boolean), [true, true, true, false, false, false, false]);
  assert.equal(first.weights[0], 255);

  seeds.push({ x: 4, y: 0 }, { x: 5, y: 0 });
  const labels = Uint32Array.of(3, 3, 0, 0, 4, 0, 5);
  const regionMask = Uint8Array.of(1, 1, 1, 1, 1, 1, 0);
  const backgroundMask = Uint8Array.of(0, 0, 1, 1, 0, 0, 0);
  const result = await recolor.buildConnectedSelectionAsync(pixels, 7, 1, {
    ...options, seeds, labels, backgroundMask, restrict: true, regionMask
  });
  assert.deepEqual([...result.weights].map(Boolean), [true, true, true, false, true, false, false]);
  assert.deepEqual(result.diagnostics, recolor.measureSelection(result.weights, labels, 7, 1, {
    data: pixels, backgroundMask, selectionMask: regionMask
  }));
  assert.equal(result.diagnostics.componentCount, 2);
  assert.equal(result.count, 4);
  assert.ok(result.outline instanceof Float32Array && result.outline.length % 4 === 0);

  const restricted = await recolor.buildConnectedSelectionAsync(pixels, 7, 1, {
    ...options, seeds, restrict: true, regionMask: Uint8Array.of(1, 0, 1, 1, 0, 0, 0)
  });
  assert.deepEqual([...restricted.weights].map(Boolean), [true, false, false, false, false, false, false]);

  const edge = image([sample, shadow]);
  const joined = recolor.buildColorRangeMask(edge, 2, 1, {
    ...options, seeds: [{ x: 0, y: 0 }, { x: 1, y: 0 }]
  });
  assert.equal(joined.diagnostics.componentCount, 1, 'two accepted adjacent seeds form one mask component');
  const gradual = image(Array.from({ length: 91 }, (_, i) => [224 - i, 223 - i, 228 - i, 255]));
  const bounded = recolor.buildColorRangeMask(gradual, 91, 1, { ...options, seeds: [seeds[0]] });
  assert.ok(bounded.weights[20] && !bounded.weights[90], 'a gradual path stays bounded by the original color');

  const size = 300;
  const large = new Uint8ClampedArray(size * size * 4).fill(224);
  let cancelled = false;
  setTimeout(() => { cancelled = true; }, 0);
  const stopped = await recolor.buildConnectedSelectionAsync(large, size, size, {
    ...options, seeds: [seeds[0]], isCancelled: () => cancelled
  });
  assert.equal(stopped, null, 'cancellation can run in another macrotask');

  const out = image([sample, shadow, highlight, transparent]);
  const weights = Uint8Array.of(255, 255, 255, 255);
  const replacement = '#1C4F9C';
  recolor.selectiveColorTransfer(out, 4, 1, weights, options.target, replacement, {
    mode: 'color-filter', coverage: 70
  });
  const rgbDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  assert.ok(rgbDistance(out.slice(0, 3), [28, 79, 156]) <= 3, 'sample reaches the replacement paint color');
  const luminance = (index) => out[index] * 0.299 + out[index + 1] * 0.587 + out[index + 2] * 0.114;
  assert.ok(luminance(4) < luminance(0) && luminance(0) < luminance(8));
  assert.deepEqual([...out.slice(12)], transparent);

  recolor.selectiveColorTransfer(gradual, 91, 1, bounded, options.target, replacement, { mode: 'color-filter' });
  for (let i = 1; i < bounded.count; i++) {
    assert.ok(gradual[i * 4 + 2] <= gradual[(i - 1) * 4 + 2], 'shading stays monotonic at the selection limit');
  }
  const pale = image([[10, 10, 10, 255], [255, 255, 255, 255]]);
  recolor.selectiveColorTransfer(pale, 2, 1, Uint8Array.of(255, 255), '#0A0A0A', '#FEFDFB', { mode: 'color-filter' });
  assert.deepEqual([...pale.slice(4)], [255, 255, 255, 255], 'bright replacement highlights clamp without RGB wraparound');
  console.log('Connected selection and filter transfer passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
