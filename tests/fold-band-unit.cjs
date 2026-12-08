'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
require(require.main === module && process.argv[2] ? path.resolve(process.argv[2]) : '../js/color-range-recolor.js');
const C = globalThis.ColorRangeRecolor;

// Both flanks of this curved raised strip connect around its lower end. The narrow
// printed stripe beside it has the same peak RGB but abrupt sides.
const W = 124, H = 96, data = new Uint8ClampedArray(W * H * 4);
const curve = y => Math.round(45 + y * .19 + 5 * Math.sin(y / 11));
const ridge = [151, 161, 177, 193, 202, 208, 211, 213, 216, 217, 216, 213, 212, 209, 204, 194, 180, 160, 151];
const center = [], print = [], ink = [], guard = [];
for (let y = 0; y < H; y++) {
  const xx = curve(y);
  for (let x = 0; x < W; x++) {
    const p = y * W + x, off = x - xx;
    let rgb = [31, 37, 45];
    if (x >= 10 && x <= 96 && y >= 8 && y <= 85) {
      // A broad highlight between seed and bevel consumes the flood's
      // accumulated tonal path, even though each intervening step is smooth.
      let tone = 151 + Math.max(0, 48 - 5 * Math.abs(x - 30));
      if (y <= 76) {
        if (Math.abs(off) <= 9) tone = ridge[off + 9];
        if (off === 12) tone = 217;
        if (off === -14) tone = 36;
        if (y >= 25 && y <= 68) {
          if (Math.abs(off) <= 1) center.push(p);
          if (off === 12) print.push(p);
          if (off === -14) ink.push(p);
        }
      }
      rgb = [tone - 4, tone, tone + 4];
    } else guard.push(p);
    data.set([...rgb, 255], 4 * p);
  }
}
const target = {r:147, g:151, b:155}, seed = {x:16, y:43, target};
async function exercise() {
  const options = {scope:'local', target, seeds:[seed], tolerance:40, coverage:70,
    autoEdgeBand:true, allowGradualShading:true, localBoundaryModel:true, captureStages:true};
  const result = await C.buildConnectedSelectionAsync(data, W, H, options);
  const staged = center.filter(p => result.stages.repaired[p] === 0).length;
  const final = center.filter(p => result.weights[p] < 250).length;
  console.log({ridgeSamples:center.length, missingConnected:center.filter(p => !result.stages.connected[p]).length, missingBeforeContour:staged, missingFinal:final,
    printSelected:print.filter(p => result.weights[p]).length, inkSelected:ink.filter(p => result.weights[p]).length});
  assert.ok(staged > center.length * .85, 'fixture exercises a genuinely clipped highlight');
  assert.ok(final <= center.length * .08, 'the curved crest receives visible paint along its length');
  for (const p of [...print, ...ink, ...guard]) assert.equal(result.weights[p], 0, 'print, recess and background');
  const exclusion = new Uint8Array(W * H);
  for (const p of center.slice(30, 42)) exclusion[p] = 1;
  const corrected = await C.buildConnectedSelectionAsync(data, W, H, {...options, exclusionMask:exclusion});
  for (const p of center.slice(30, 42)) assert.equal(corrected.weights[p], 0, 'an excluded part of the crest stays erased');
}
exercise().catch(error => {console.error(error); process.exitCode = 1;});
