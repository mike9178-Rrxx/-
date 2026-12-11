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

  // The selection/repair helper still runs before filtering. Keep its existing
  // default reference parity and measured photo-reference allowance independently.
  const readRefs = map => typeof map?.get === 'function' ?
    Array.from({ length: W * H }, (_, p) => map.get(p)) : Array.from(map || []);
  for (const [label, options, maxDiffering, maxDelta] of [
    ['default', undefined, 0, 0], ['photo', { referenceSpace: 'photo' }, 7, 28416]
  ]) {
    const a = readRefs(await web.buildPaintReferencesAsync(src, W, H, webMask.weights, options));
    const b = readRefs(await desktop.buildPaintReferencesAsync(src, W, H, desktopMask.weights, options));
    const diff = diffStats(a, b);
    console.log('3. Selection references %s: entries=%d of %d, maxDiff=%d', label, diff.differing, a.length, diff.maxDiff);
    if (a.length !== W * H || b.length !== W * H || diff.differing > maxDiffering || diff.maxDiff > maxDelta) {
      failures.push('selection references ' + label);
    }
  }

  // Compare the surviving photo path, including partial automatic and manual edge pixels.
  const photoMask = Uint8Array.from(webMask.weights, (w, p) => w ? [255, 190, 61][p % 3] : 0);
  const selection = { weights: photoMask, surfaceWeights: webMask.weights,
    automaticWeights: Uint8Array.from(photoMask, (w, p) => p % 2 ? w : 0) };
  for (const filterExposure of [-60, 0, 60]) {
    const render = api => {
      const pixels = src.slice();
      const entries = api.selectiveColorTransfer(pixels, W, H, selection, target, replacement,
        { mode: 'color-filter', referenceSpace: 'photo', originalData: src, filterExposure, coverage: 93, collect: true });
      return { pixels, ...entries };
    };
    const a = render(web), b = render(desktop);
    const diff = diffStats(a.pixels, b.pixels);
    console.log('4. Photo filter %s: bytes=%d of %d, maxDiff=%d', filterExposure, diff.differing, a.pixels.length, diff.maxDiff);
    if (diff.differing || a.count !== b.count || diffStats(a.idx, b.idx).differing ||
        diffStats(a.old, b.old).differing || diffStats(a.new, b.new).differing) failures.push('photo filter ' + filterExposure);
  }

  if (failures.length) {
    console.log('PARITY FAIL: diverged in ' + failures.join(', ') + '. See docs/desktop-web-parity.md.');
    process.exitCode = 1;
    return;
  }
  console.log('PARITY PASS: masks and filter output are byte-exact; selection-reference drift does not exceed baseline.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
