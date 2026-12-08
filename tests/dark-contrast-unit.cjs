const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const { buildConnectedSelectionAsync } = globalThis.ColorRangeRecolor;

const W = 64, H = 40;
const index = (x, y) => y * W + x;
const first = { x: 17, y: 18 };
const second = { x: 46, y: 18 };

function scene(level, offset, textured = false) {
  const data = new Uint8ClampedArray(W * H * 4);
  const firstPlate = new Uint8Array(W * H);
  const secondPlate = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = index(x, y);
      const onPlates = x >= 7 && x <= 56 && y >= 6 && y <= 33;
      let tone = 152;
      if (onPlates) {
        const samePlate = x < 32;
        const grain = (x * 7 + y * 11) % 5 === 0 ? 1 : 0;
        const isolated = samePlate && ((x === 19 && y === 15) || (x === 20 && y === 15)) ? 5 : 0;
        const texture = textured && !samePlate ? [0, 8, 0, -8][x % 4] : 0;
        tone = level + Math.floor((y - 6) / 5) + (samePlate ? 0 : offset) + grain + isolated + texture;
        (samePlate ? firstPlate : secondPlate)[p] = 1;
      }
      data.set([tone, tone, tone, 255], p * 4);
    }
  }
  return { data, firstPlate, secondPlate };
}

function sample(data, point) {
  const k = index(point.x, point.y) * 4;
  return { ...point, target: { r: data[k], g: data[k + 1], b: data[k + 2] } };
}

function select(data, points, extra = {}) {
  const seeds = points.map(point => sample(data, point));
  return buildConnectedSelectionAsync(data, W, H, {
    target: seeds[0].target, seeds, tolerance: 40, coverage: 70, edgeExpand: 0, ...extra
  });
}

function assertPlate(weights, plate, message) {
  const mismatch = weights.findIndex((weight, p) => !!weight !== !!plate[p]);
  assert.equal(mismatch, -1, `${message} at (${mismatch % W}, ${Math.floor(mismatch / W)})`);
}

(async () => {
  for (const level of [17, 32]) {
    const { data, firstPlate, secondPlate } = scene(level, 5);
    for (const extra of [{}, { tolerance: 100, coverage: 100, edgeExpand: 2 }]) {
      const one = await select(data, [first], extra);
      const two = await select(data, [second], extra);
      assertPlate(one.weights, firstPlate, 'dark gray boundary stops growth and repair across a weak continuous step');
      assertPlate(two.weights, secondPlate, 'the same contour protects from the opposite direction');
      const union = await select(data, [first, second], extra);
      assertPlate(union.weights, firstPlate.map((value, p) => value || secondPlate[p]), 'Shift joins both independently selected plates');
    }
  }
  const { data, firstPlate } = scene(30, 0, true);
  const smooth = await select(data, [first]);
  // A texture transition locates the contour to a small strip rather than
  // proving which material owns each blended pixel next to it.
  for (let p = 0; p < firstPlate.length; p++) {
    const x = p % W;
    if (x === 31 || x === 32) continue;
    assert.equal(!!smooth.weights[p], !!firstPlate[p], `texture transition at (${x}, ${Math.floor(p / W)})`);
  }
  const colored = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = x >= 7 && x <= 56 && y >= 6 && y <= 33;
    colored.set(inside ? [x < 32 ? 23 : 11, 0, 0, 255] : [152, 152, 152, 255], index(x, y) * 4);
  }
  const darkRed = await select(colored, [first]);
  assert.equal(darkRed.count, 50 * 28, 'a small absolute RGB span does not make a strongly tinted shadow neutral');
  console.log('Dark neutral contrast: weak contours, texture transition, gradual shade, isolated noise and independent Shift PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
