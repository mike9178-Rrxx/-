'use strict';
// A continuously lit curved panel, white lettering and a separate panel of the same pigment.
const assert = require('node:assert/strict');
const path = require('node:path');
const kernel = require.main === module && process.argv[2] ? path.resolve(process.argv[2]) :
  path.join(__dirname, '../js/color-range-recolor.js');
require(kernel);
const W = 220, H = 120;
const data = new Uint8ClampedArray(W * H * 4);
const paint = [], lettering = [], seam = [], adjacent = [];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let rgb = [94, 83, 72];
    const p = y * W + x;
    if (y >= 20 && y < 100 && x >= 18 && x < 197) {
      const t = Math.min(1, Math.max(0, (x - 20) / 129));
      const diffuse = .48 + .52 * (1 - t * t);
      const specular = 112 * Math.exp(-(((t - .18) / .18) ** 2));
      rgb = [3, 45, 163].map(c => Math.round(c * diffuse + specular * (1-c/255)));
      if (x >= 151 && x <= 154) {
        rgb = [10, 13, 23];
        seam.push(p);
      } else if (x > 154) {
        rgb = [3, 29, 115];
        adjacent.push(p);
      } else if (x >= 79 && x <= 85 && y >= 35 && y <= 54 && (x < 81 || y < 38 || y === 45)) {
        rgb = [201, 209, 224];
        lettering.push(p);
      } else if (x > 20 && x < 149 && y > 22 && y < 97) paint.push(p);
    }
    data.set([...rgb,255], p * 4);
  }
}
(async () => {
  const api = globalThis.ColorRangeRecolor;
  const results = [];
  for (const x of [98, 143, 46]) {
    const y = 66, k = 4 * (y * W + x);
    const target = api.packRGB(data[k], data[k + 1], data[k + 2]);
    const selection = await api.buildConnectedSelectionAsync(data, W, H, {
      target, seeds: [{x,y,target}], scope:'local', tolerance:40, coverage:70,
      autoEdgeBand:true, localBoundaryModel:true, allowGradualShading:true, includeBackground:false
    });
    const count = (group, threshold) => group.filter(p => selection.weights[p] >= threshold).length;
    results.push({ x, strongPaint:count(paint,192), of:paint.length,
      decal:count(lettering,1), seam:count(seam,1), neighbor:count(adjacent,1) });
  }
  if (require.main === module) console.table(results);
  for (const result of results) {
    assert.ok(result.strongPaint >= result.of * .97, 'continuous curved paint from x=' + result.x);
    assert.equal(result.decal, 0);
    assert.equal(result.seam, 0);
    assert.equal(result.neighbor, 0);
  }
  console.log('Curved paint selection PASS: shade, diffuse body, reflection, lettering and same-pigment neighbor');
})().catch(error => { console.error(error); process.exitCode = 1; });
