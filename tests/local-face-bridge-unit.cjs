const assert = require('node:assert/strict');
const path = require('node:path');
require(process.argv[2] ? path.resolve(process.argv[2]) : '../js/color-range-recolor.js');

// Two touching facets differ by a small but coherent step. Several rows of
// softened paint interrupt the step, while the upper facet has a narrow tip.
const W = 1050, H = 1010;
const data = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let tone = 48;
  if (x >= 52 && x <= 159 && y >= 45 && y <= 141) {
    tone = 170 + Math.round((x - 52) / 6);
    if (y >= 92) tone -= 29;
    if (x >= 94 && x <= 95 && y >= 89 && y <= 95) {
      tone = 170 + Math.round((x - 52) / 6) - Math.round((y - 89) * 29 / 6);
    }
  }
  if (x >= 22 && x < 52 && Math.abs(y - 60) <= Math.floor((x - 22) / 8)) tone = 170;
  data.set([tone, tone + 2, tone + 4, 255], (y * W + x) * 4);
}
const seed = (x, y) => {
  const k = (y * W + x) * 4;
  return { x, y, target: { r: data[k], g: data[k + 1], b: data[k + 2] } };
};
const a = seed(110, 65), b = seed(110, 115);
const pick = (seeds, options) => ColorRangeRecolor.buildConnectedSelectionAsync(data, W, H, {
  target: seeds[0].target, seeds, scope: 'local', tolerance: 40, coverage: 70,
  autoEdgeBand: true, localBoundaryModel: true, allowGradualShading: true, captureStages: true, ...options
});

(async () => {
  const top = await pick([a]);
  const base = await pick([b]);
  const at = (range, x, y) => range.stages.connected[y * W + x];
  assert.equal(at(top, 110, 115), 0, 'small breach in a fold must not seed the adjacent panel');
  assert.equal(at(base, 110, 65), 0, 'the same fold cuts the flood from the other side');
  assert.equal(at(top, 23, 60), 255, 'an attached taper with no competing face reaches its tip');
  assert.equal(at(top, 155, 65), 255, 'a smooth shade ramp reaches the opposite lip');
  const union = await pick([a, b]);
  for (let p = 0; p < W * H; p++) assert.equal(union.stages.connected[p],
    Math.max(top.stages.connected[p], base.stages.connected[p]), 'Shift preserves independent floods');
  const whole = await pick([{ ...a, wholePart: true }]);
  assert.equal(at(whole, 110, 115), 255, 'explicit whole-part expansion keeps its soft-fold behavior');
  const global = await pick([a], { scope: 'global' });
  assert.equal(at(global, 110, 115), 255, 'global discovery keeps finding independently matching paint');
  // A narrow outlined rim connects to its panel through two shaded lanes.
  // A neighbouring panel also touches this rim, across one thin break.
  for (const transpose of [false, true]) {
    const painted = new Uint8ClampedArray(W * H * 4);
    const index = (x,y) => transpose ? x*W+y : y*W+x;
    function patch(x0,y0,x1,y1,tone) {
      for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++)
        painted.set([tone,tone+2,tone+3,255],4*index(x,y));
    }
    patch(72,82,99,106,185);
    patch(80,71,85,79,173);
    patch(81,79,82,82,177);
    patch(92,59,120,77,168);
    patch(86,73,92,73,173);
    const rim = {x:transpose ? 76 : 82, y:transpose ? 82 : 76, target:{r:173,g:175,b:176}};
    const range = await ColorRangeRecolor.buildConnectedSelectionAsync(painted,W,H,{
      target:rim.target, seeds:[rim], scope:'local', tolerance:40, coverage:70,
      autoEdgeBand:true, localBoundaryModel:true, allowGradualShading:true, captureStages:true
    });
    assert.equal(range.stages.connected[index(88,91)],255,'a narrow rim must retain its supported painted interior');
    assert.equal(range.weights[index(102,67)],0,'single-lane contact must not select the neighbouring panel');
  }
  // Two equally small faces touch the same broad panel through narrow necks.
  // One neck darkens into its face. The other crosses a groove and then
  // brightens back to the original paint level on a neighbouring face.
  const grooved = new Uint8ClampedArray(W * H * 4);
  function paintedRow(left, right, y, tone) {
    for (let x = left; x <= right; x++) {
      grooved.set([tone, tone + 2, tone + 3, 255], 4 * (y * W + x));
    }
  }
  for (let y = 30; y <= 109; y++) paintedRow(30, 147, y, 190);
  for (let y = 110; y <= 123; y++) {
    paintedRow(66, 68, y, 190 - 2 * (y - 109));
    paintedRow(114, 116, y, 190 - 5 * Math.min(y - 109, 124 - y));
  }
  for (let y = 124; y <= 166; y++) {
    paintedRow(60, 75, y, 162);
    paintedRow(108, 123, y, 190);
  }
  const panel = { x: 89, y: 75, target: { r: 190, g: 192, b: 193 } };
  const groovePick = await ColorRangeRecolor.buildConnectedSelectionAsync(grooved, W, H, {
    target: panel.target, seeds: [panel], scope: 'local', tolerance: 40, coverage: 70,
    autoEdgeBand: true, localBoundaryModel: true, allowGradualShading: true, captureStages: true
  });
  assert.equal(at(groovePick, 66, 141), 255, 'a narrow extension can darken continuously into its far face');
  assert.equal(at(groovePick, 114, 141), 0, 'a groove must separate even a much smaller neighbouring face');
  assert.equal(groovePick.weights[141 * W + 114], 0, 'edge repair must respect the groove');
  // A curved, softly sampled lip lets a flood walk along its tangent and enter
  // the plate behind it. A broad lighting ramp on one plate must remain usable.
  const side = 204;
  for (const softRamp of [false, true]) for (const rotated of [false, true]) {
    const pixels = new Uint8ClampedArray(side * side * 4);
    const point = (x, y) => rotated ? { x: side - 1 - y, y: x } : { x, y };
    const index = (x, y) => {
      const p = point(x, y);
      return p.y * side + p.x;
    };
    for (let y = 35; y <= 160; y++) for (let x = 26; x <= 180; x++) {
      const distance = x - 103 - 11 * Math.sin((y - 80) / 31) - .24 * (y - 95);
      const width = softRamp ? 24 : 2.8;
      const blend = Math.max(0, Math.min(1, .5 + distance / width));
      const lip = softRamp ? 0 : 11 * Math.exp(-(((distance - 1.5) / 1.6) ** 2));
      const grain = 1.7 * Math.sin(x * 3 + y * 5) + 1.1 * Math.cos(y * 4 - x * 7);
      const value = 174 + 36 * blend + lip + grain;
      pixels.set([value, value + 1, value + 3, 255], 4 * index(x, y));
    }
    const target = { r: 210, g: 211, b: 213 };
    const range = await ColorRangeRecolor.buildConnectedSelectionAsync(pixels, side, side, {
      scope: 'local', target, seeds: [{ ...point(152, 97), target }], tolerance: 40, coverage: 70,
      autoEdgeBand: true, localBoundaryModel: true, allowGradualShading: true
    });
    for (let y = 82; y < 104; y++) for (let x = 56; x < 77; x++) {
      assert.equal(range.weights[index(x, y)], softRamp ? 255 : 0,
        softRamp ? 'continuous shading stays in the picked plate' : 'a curved reflective lip separates overlapping plates');
      assert.equal(range.weights[index(x + 85, y)], 255, 'the intended plate keeps its paint');
    }
  }
  console.log('Local face bridge, small groove, reflective lip, taper, smooth shade, Shift, whole part and global PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
