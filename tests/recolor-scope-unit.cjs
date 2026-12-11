const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const W = 120, H = 64;
const paint = [196, 204, 212];
const points = { first: [18, 24], second: [54, 24], third: [90, 24], backdrop: [1, 3],
  red: [50, 20], black: [24, 34], excluded: [16, 30], transparent: [14, 16], lowAlpha: [15, 16], translucent: [16, 16] };
const at = ([x, y]) => y * W + x;

function fixture() {
  const data = new Uint8ClampedArray(W * H * 4);
  const regionMask = new Uint8Array(W * H), exclusionMask = new Uint8Array(W * H);
  const plates = [[8, 10, 28, 46], [44, 10, 64, 46], [80, 10, 100, 46]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x;
    const selected = plates.some(([x0,y0,x1,y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
    let color = selected || x < 4 && y < 8 ? paint : [31, 44, 39];
    if (x >= 49 && x <= 51 && y >= 19 && y <= 21) color = [193, 36, 48];
    if (x >= 23 && x <= 24 && y >= 33 && y <= 36) color = [5, 6, 8];
    data.set([...color, 255], p * 4);
    if (x >= 6 && x <= 69 && y >= 8 && y <= 49) regionMask[p] = 1;
  }
  data[at(points.transparent) * 4 + 3] = 0;
  data[at(points.lowAlpha) * 4 + 3] = 7;
  data[at(points.translucent) * 4 + 3] = 128;
  exclusionMask[at(points.excluded)] = 1;
  return { data, regionMask, exclusionMask };
}

async function run() {
  const C = globalThis.ColorRangeRecolor;
  const { data, regionMask, exclusionMask } = fixture();
  const target = { r: paint[0], g: paint[1], b: paint[2] };
  const seed = point => ({ x: point[0], y: point[1], target });
  const base = { target, seeds: [seed(points.first)], tolerance: 40, coverage: 70, edgeExpand: 0, exclusionMask };
  const select = options => C.buildConnectedSelectionAsync(data, W, H, { ...base, ...options });
  const local = await select({});
  const explicit = await select({ scope: 'local' });
  assert.deepEqual(local.weights, explicit.weights, 'local remains the default');
  assert.equal(local.weights[at(points.first)], 255);
  for (const point of [points.second, points.third, points.backdrop]) assert.equal(local.weights[at(point)], 0);

  const region = await select({ scope: 'region', regionMask });
  assert.equal(region.weights[at(points.first)], 255);
  assert.equal(region.weights[at(points.second)], 255, 'region mode selects a disconnected matching part');
  assert.equal(region.weights[at(points.third)], 0);
  assert.equal(region.weights[at(points.backdrop)], 0);
  const empty = await select({ scope: 'region' });
  assert.equal(empty.count, 0);
  assert.equal(empty.reason, 'no-region');
  const blank = await select({ scope: 'region', regionMask: new Uint8Array(W * H) });
  assert.equal(blank.count, 0);
  assert.equal(blank.reason, 'no-region');

  const global = await select({ scope: 'global', restrict: true, regionMask });
  for (const point of [points.first, points.second, points.third, points.backdrop]) assert.equal(global.weights[at(point)], 255,
    'global explicitly includes matching pixels across the whole source');
  const shifted = await select({ seeds: [seed(points.first), seed(points.third)] });
  assert.equal(shifted.weights[at(points.first)], 255);
  assert.equal(shifted.weights[at(points.third)], 255);
  assert.equal(shifted.weights[at(points.second)], 0, 'Shift adds only the independently sampled local part');

  for (const mask of [local, region, global, shifted]) {
    for (const point of [points.red, points.black, points.excluded, points.transparent, points.lowAlpha])
      assert.equal(mask.weights[at(point)], 0, 'details, erasure and transparent protection remain hard');
    const output = data.slice();
    C.selectiveColorTransfer(output, W, H, mask, target, '#808080', { mode: 'color-filter', originalData: data });
    for (let p = 0; p < mask.weights.length; p++) {
      if (!mask.weights[p]) assert.deepEqual(output.subarray(p * 4, p * 4 + 4), data.subarray(p * 4, p * 4 + 4));
      assert.equal(output[p * 4 + 3], data[p * 4 + 3]);
    }
    assert.equal(mask.count, mask.weights.filter(Boolean).length);
  }
  assert.ok(region.weights.every((weight, p) => !weight || regionMask[p]), 'all repairs obey the drawn region');
  assert.equal(global.weights[at(points.translucent)], 255);

  const large = new Uint8ClampedArray(600 * 600 * 4);
  for (let p = 0; p < large.length; p += 4) large.set([...paint, 255], p);
  let cancelled = false;
  setTimeout(() => { cancelled = true; }, 0);
  const stale = await C.buildConnectedSelectionAsync(large, 600, 600,
    { ...base, scope: 'global', exclusionMask: null, isCancelled: () => cancelled });
  assert.equal(stale, null, 'whole-image matching yields and honors cancellation');
  console.log('Recolor scope unit PASS: local default, disconnected region/global matching, explicit Shift, hard details/alpha/erasure and cancellation');
}

module.exports = { fixture, W, H, points, paint, run };
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
