const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const C = globalThis.ColorRangeRecolor;
const W = 100, H = 70;
const at = (x, y) => y * W + x;
const source = new Uint8ClampedArray(W * H * 4);
const glint = at(65, 34), decal = at(53, 45), line = at(44, 42), opening = at(70, 45);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = at(x, y);
    const plate = x >= 15 && x <= 83 && y >= 12 && y <= 57;
    let value = plate ? 141 + (x - 24) * .8 : 63;
    if (Math.abs(x - 65) + Math.abs(y - 34) === 1) value += 15;
    if (p === glint) value = 215;
    if (p === decal) value = 218; // Isolated bright label with no continuous light apron.
    if (x === 44 && y >= 40 && y <= 46) value = 20;
    source.set([value, value + 2, value + 4, p === opening ? 0 : 255], p * 4);
  }
}
const target = '#8D8F91';
const pick = opts => C.buildConnectedSelectionAsync(source, W, H, {
  target, seeds: [{ x: 24, y: 35, target }], tolerance: 40, coverage: 70, ...opts
});

(async () => {
  const core = await pick({ fillHoles: false });
  const filled = await pick({ captureStages: true });
  console.log('Glint weights', core.weights[glint], '→', filled.weights[glint]);
  assert.equal(core.weights[glint], 0, 'seed tolerance leaves a pinhole in the highlight');
  assert.equal(filled.weights[glint], 255, 'a compact glint with smooth original light on all sides is filled');
  for (const p of [decal, line, opening, at(84, 34)]) assert.equal(filled.weights[p], 0);
  const excluded = new Uint8Array(W * H);
  excluded[glint] = 1;
  assert.equal((await pick({ exclusionMask: excluded })).weights[glint], 0, 'manual exclusion remains authoritative');
  const output = source.slice();
  C.selectiveColorTransfer(output, W, H, filled, target, '#7541A7', {
    mode: 'paint', originalData: source, paintReferenceY: filled.paintReferenceY
  });
  for (const p of [decal, line, opening, at(84, 34)]) {
    assert.deepEqual(output.slice(p * 4, p * 4 + 4), source.slice(p * 4, p * 4 + 4));
  }
  console.log('Interior highlight PASS: repaired glint, decal, engraving, opening and exclusion');
})().catch(error => { console.error(error); process.exitCode = 1; });
