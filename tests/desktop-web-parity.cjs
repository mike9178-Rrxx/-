'use strict';
/*
 * Desktop / web ColorRangeRecolor parity check (Phase 1, read-only).
 *
 * tools/stage-desktop.cjs swaps js/color-range-recolor.js for
 * js/desktop/color-range-recolor.js ("separately verified daily desktop
 * lighting rules") when staging the Windows build, so the two kernels can
 * drift apart silently. This script runs the SAME synthetic image and the
 * SAME color through both kernels in separate vm contexts and compares the
 * pixel-level output. It does NOT merge the kernels and needs no browser,
 * no network and no third-party dependency:
 *
 *   node tests/desktop-web-parity.cjs
 *
 * Exit code 0 = every compared output matched. Exit code 1 = at least one
 * comparison diverged (details are printed; see docs/desktop-web-parity.md).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
require('./recolor-thresholds.cjs');

const root = path.resolve(__dirname, '..');

function loadKernel(relativePath) {
  // The kernels run in browsers, where performance/setTimeout are globals.
  // A bare vm context has neither, so provide them explicitly.
  const sandbox = { window: {}, performance, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, relativePath), 'utf8'), sandbox);
  const api = sandbox.window.ColorRangeRecolor;
  assert.ok(api, relativePath + ' must expose window.ColorRangeRecolor');
  return api;
}

function syntheticImage(W, H) {
  const src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const shade = 200 + ((x + y) % 5) * 4;
      let r = shade, g = shade, b = shade; // neutral background
      if (x < 10 && y >= 2 && y < 14) { // blue armor, left, with a luminance gradient
        const light = 150 + x * 6 + (y % 3) * 8;
        r = 47; g = 111; b = Math.min(255, light + 40);
      } else if (x >= 14 && y >= 2 && y < 14) { // red armor, right
        r = 178; g = 60; b = 50;
      }
      src.set([r, g, b, 255], p * 4);
    }
  }
  return src;
}

function mapToArray(value, length) {
  if (!value) return null;
  if (typeof value.get === 'function') {
    const out = new Array(length);
    for (let i = 0; i < length; i++) out[i] = value.get(i);
    return out;
  }
  return Array.from(value);
}

function diffStats(a, b) {
  let differing = 0, maxDiff = 0, first = -1;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d) { differing++; if (d > maxDiff) maxDiff = d; if (first < 0) first = i; }
  }
  return { differing, maxDiff, first, lengthDiff: a.length - b.length };
}

async function main() {
  const web = loadKernel('js/color-range-recolor.js');
  const desktop = loadKernel('js/desktop/color-range-recolor.js');
  console.log('web kernel VERSION: ' + web.VERSION + ' | desktop kernel VERSION: ' + desktop.VERSION);

  const W = 24, H = 16;
  const src = syntheticImage(W, H);
  const target = '#2f6fb2';
  const replacement = '#c8102e';
  const failures = [];

  // 1. Color range mask for the blue armor.
  const webMask = web.buildColorRangeMask(src, W, H, { target, tolerance: 40, coverage: 70 });
  const desktopMask = desktop.buildColorRangeMask(src, W, H, { target, tolerance: 40, coverage: 70 });
  const maskDiff = diffStats(webMask.weights, desktopMask.weights);
  console.log('1. buildColorRangeMask: web count=' + webMask.count + ', desktop count=' + desktopMask.count +
    ', differing weights=' + maskDiff.differing + ', maxDiff=' + maskDiff.maxDiff);
  if (webMask.count !== desktopMask.count || maskDiff.differing) failures.push('buildColorRangeMask');

  // 2. Filter transfer using the same selected pixels on each kernel.
  const webOut = src.slice();
  const desktopOut = src.slice();
  const webResult = web.selectiveColorTransfer(webOut, W, H, webMask.weights, target, replacement, { mode: 'color-filter', collect: true });
  const desktopResult = desktop.selectiveColorTransfer(desktopOut, W, H, desktopMask.weights, target, replacement, { mode: 'color-filter', collect: true });
  const outDiff = diffStats(webOut, desktopOut);
  const idxDiff = webResult.idx && desktopResult.idx ? diffStats(webResult.idx, desktopResult.idx) : { differing: -1 };
  console.log('2. selectiveColorTransfer (color-filter): web count=' + webResult.count + ', desktop count=' + desktopResult.count +
    ', differing output bytes=' + outDiff.differing + ', maxDiff=' + outDiff.maxDiff +
    ', differing idx entries=' + idxDiff.differing);
  if (webResult.count !== desktopResult.count || outDiff.differing || idxDiff.differing) failures.push('selectiveColorTransfer');

  // 3. Paint-reference (lighting) values for the same selection. This is the
  // area where the desktop kernel carries its own "daily lighting rules".
  const webRefs = mapToArray(await web.buildPaintReferencesAsync(src, W, H, webMask.weights), W * H);
  const desktopRefs = mapToArray(await desktop.buildPaintReferencesAsync(src, W, H, desktopMask.weights), W * H);
  if (webRefs && desktopRefs) {
    const refDiff = diffStats(webRefs, desktopRefs);
    console.log('3. buildPaintReferencesAsync: differing entries=' + refDiff.differing + ' of ' + (W * H) +
      ', maxDiff=' + refDiff.maxDiff + ', first differing pixel=' + refDiff.first);
    if (refDiff.differing) failures.push('buildPaintReferencesAsync');
  } else {
    console.log('3. buildPaintReferencesAsync: could not compare (one side returned no usable map)');
    failures.push('buildPaintReferencesAsync (uncomparable)');
  }

  // 4. Photo-mode paint references and transfer. This is the area the
  // desktop kernel actually changed (bevel / engraved-contact lighting
  // rules in the photo paint-reference computation), so it is compared
  // separately from the default-mode checks above.
  const webRefsPhoto = mapToArray(await web.buildPaintReferencesAsync(src, W, H, webMask.weights, { referenceSpace: 'photo' }), W * H);
  const desktopRefsPhoto = mapToArray(await desktop.buildPaintReferencesAsync(src, W, H, desktopMask.weights, { referenceSpace: 'photo' }), W * H);
  if (webRefsPhoto && desktopRefsPhoto) {
    const refPhotoDiff = diffStats(webRefsPhoto, desktopRefsPhoto);
    console.log('4a. buildPaintReferencesAsync (photo): differing entries=' + refPhotoDiff.differing + ' of ' + (W * H) +
      ', maxDiff=' + refPhotoDiff.maxDiff + ', first differing pixel=' + refPhotoDiff.first);
    if (refPhotoDiff.differing) failures.push('buildPaintReferencesAsync (photo)');
    const webPhotoOut = src.slice();
    const desktopPhotoOut = src.slice();
    const webPhoto = web.selectiveColorTransfer(webPhotoOut, W, H, webMask.weights, target, replacement,
      { mode: 'paint', referenceSpace: 'photo', originalData: src, paintReferences: webRefsPhoto, coverage: 100, collect: true });
    const desktopPhoto = desktop.selectiveColorTransfer(desktopPhotoOut, W, H, desktopMask.weights, target, replacement,
      { mode: 'paint', referenceSpace: 'photo', originalData: src, paintReferences: desktopRefsPhoto, coverage: 100, collect: true });
    const photoDiff = diffStats(webPhotoOut, desktopPhotoOut);
    console.log('4b. selectiveColorTransfer (paint/photo): web count=' + webPhoto.count + ', desktop count=' + desktopPhoto.count +
      ', differing output bytes=' + photoDiff.differing + ', maxDiff=' + photoDiff.maxDiff);
    if (webPhoto.count !== desktopPhoto.count || photoDiff.differing) failures.push('selectiveColorTransfer (paint/photo)');
  } else {
    console.log('4. photo-mode comparison: could not compare (one side returned no usable map)');
    failures.push('photo mode (uncomparable)');
  }

  if (failures.length) {
    console.log('PARITY FAIL: diverged in ' + failures.join(', ') + '. See docs/desktop-web-parity.md.');
    process.exitCode = 1;
    return;
  }
  console.log('PARITY PASS: web and desktop kernels produced identical output on this fixture.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
