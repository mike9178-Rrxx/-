
'use strict';

const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const W = 64, H = 52;
const yellow = [224, 179, 27], wall = [97, 110, 125];
const at = (x, y) => y * W + x;
const sum = weights => weights.reduce((n, value) => n + Number(!!value), 0);
const W2 = 116, H2 = 84;

for (const kernel of ['../js/color-range-recolor.js', '../js/desktop/color-range-recolor.js']) {
  require(resolve(__dirname, kernel));
  const api = globalThis.ColorRangeRecolor;
  const data = new Uint8ClampedArray(W * H * 4);
  const original = new Uint8Array(W * H);
  const gold = new Uint8Array(W * H);
  const fringe = new Uint8Array(W * H);
  const edgeX = y => y < 37 ? 42 : 42 - 2 * (y - 37);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = at(x, y), edge = edgeX(y);
    const face = y >= 8 && y < 44 && x >= 11 && x < edge;
    gold[p] = face;
    original[p] = face && (x < edge - 2 || y >= 37 || y <= 12) ? 255 : 0;
    fringe[p] = y >= 15 && y <= 33 && face && !original[p];
    data.set([...(face ? yellow : wall), 255], p * 4);
  }
  const baseline = api.refineSelectionEdges(data, W, H, original,
    { target: 0xe0b31b, preciseSelection: true, edgeExpand: 5, contourSnap: false });
  const result = api.refineSelectionEdges(data, W, H, original,
    { target: 0xe0b31b, preciseSelection: true, edgeExpand: 5 });
  const metrics = mask => {
    let fringeMiss = 0, spill = 0;
    for (let p = 0; p < mask.length; p++) {
      if (fringe[p] && !mask[p]) fringeMiss++;
      if (!gold[p] && mask[p]) spill++;
    }
    return { fringeMiss, spill, area: sum(mask), tip: mask[at(edgeX(43) - 1, 43)] };
  };
  const before = metrics(baseline.weights), after = metrics(result.weights);
  console.log(kernel, { before, after });
  assert.ok(before.fringeMiss > 0, 'legacy narrow expansion leaves a same-pigment rim');
  assert.equal(after.fringeMiss, 0, 'the supported same-pigment rim stops at the true edge');
  assert.equal(after.spill, before.spill);
  assert.equal(after.tip, before.tip, 'already-selected corner is not rounded off');
  assert.ok(after.area <= before.area * 1.1);
  assert.equal(original[at(40, 20)], 0, 'input mask is unchanged');

  // Independent pixel test with the exact dark-blue replacement requested.
  // Both cases use the same paint function; only their selection mask changes.
  const colorMetrics = selection => {
    const out = data.slice();
    api.selectiveColorTransfer(out, W, H, selection, 0xe0b31b, 0x101354,
      { mode: 'paint', referenceSpace: 'photo', originalData: data, paintFinish: true, paintShape: true });
    let yellowLeft = 0, neighborChanged = 0;
    for (let p = 0; p < W * H; p++) {
      const k = p * 4;
      const unchanged = [0,1,2].every(c => out[k+c] === data[k+c]);
      if (fringe[p] && unchanged) yellowLeft++;
      if (!gold[p] && !unchanged) neighborChanged++;
    }
    return { yellowLeft, neighborChanged };
  };
  const oldCoat = colorMetrics(baseline), newCoat = colorMetrics(result);
  assert.deepEqual(oldCoat, { yellowLeft: 38, neighborChanged: 0 });
  assert.deepEqual(newCoat, { yellowLeft: 0, neighborChanged: 0 });
  console.log(kernel, { oldCoat, newCoat });


  const partlyMixed = data.slice();
  for (let y = 14; y <= 34; y++) partlyMixed.set(
    [...yellow.map((v,c) => Math.round(v * .55 + wall[c] * .45)),255], at(41,y) * 4);
  const transition = api.refineSelectionEdges(partlyMixed, W, H, original,
    { target: 0xe0b31b, preciseSelection: true, edgeExpand: 5 });
  assert.equal(transition.weights[at(40,20)], 255, 'recover same paint before an anti-aliased rim');
  assert.ok(transition.weights[at(41,20)] > 100 && transition.weights[at(41,20)] < 200,
    'give the 55% yellow transition fractional, not full, coverage');
  assert.equal(transition.weights[at(42,20)], 0, 'never recolor the unmixed foreign neighbor');

  const restricted = api.refineSelectionEdges(data, W, H, original,
    { target: 0xe0b31b, preciseSelection: true, edgeExpand: 5, exclusionMask: Uint8Array.from(original, (_, p) => Number(p === at(40, 20))) });
  assert.equal(restricted.weights[at(40, 20)], 0);
  const edge = api.findContourEdge(data, W, H, 38, 20, 1, 0, 5);
  assert.ok(edge && Math.abs(edge.x - 41.5) < .5, 'strong edge location is available to manual brush');


  // A faint chip of the same surface should close, but genuine dark holes,
  // including small ones, must remain openings. Ground truth is defined by
  // the synthetic geometry, not by output pixel count or repaint mapping.
  const pale = new Uint8ClampedArray(W2 * H2 * 4);
  const chip = (x,y) => x >= 42 && x < 47 && y >= 31 && y < 36;
  const dark = (x,y) => x >= 65 && x < 69 && y >= 39 && y < 45;
  const face = (x,y) => x > 12 && x < 102 && y > 10 && y < 71;
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
    const color = face(x,y) && !dark(x,y) ? chip(x,y) ? yellow.map(c => c + 4) : yellow : wall;
    pale.set([...color,255], (y * W2 + x) * 4);
  }
  const opts = { target: 0xe0b31b, scope: 'local', seeds: [{ x: 30, y: 45, target: 0xe0b31b }],
    coverage: 70, tolerance: 24, edgeExpand: 5, preciseSelection: true, localBoundaryModel: true,
    allowGradualShading: true, autoEdgeBand: true };
  const compare = snap => api.buildColorRangeMask(pale, W2, H2, { ...opts, contourSnap: snap });
  const poreMetrics = mask => {
    let specks = 0, spill = 0;
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
      const weight = mask[y * W2 + x];
      if (chip(x,y) && !weight) specks++;
      if ((!face(x,y) || dark(x,y)) && weight) spill++;
    }
    return { specks, spill, area: sum(mask) };
  };
  const basePore = poreMetrics(compare(false).weights), nextPore = poreMetrics(compare(true).weights);
  console.log(kernel, { basePore, nextPore });
  assert.equal(basePore.specks, 25);
  assert.equal(nextPore.specks, 0, 'enclosed same-surface speck removed from miss count');
  assert.equal(nextPore.spill, 0, 'real dark hole and exterior remain unselected');
  assert.equal(nextPore.area - basePore.area, 25);

}
