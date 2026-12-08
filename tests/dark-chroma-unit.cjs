const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const { buildConnectedSelectionAsync } = globalThis.ColorRangeRecolor;

const W = 80, H = 48;
const panel = (x, y) => x >= 8 && x <= 52 && y >= 8 && y <= 39;
const adjacent = (x, y) => x >= 55 && x <= 68 && y >= 8 && y <= 39;

function makeScene(light, shade, noise) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let rgb = noise.map((channel, i) => channel + (x * 3 + y + i) % 3);
    if (panel(x, y)) {
      const mix = Math.max(0, Math.min(1, (x - 13) / 34));
      rgb = light.map((v, i) => v * (1 - mix) + shade[i] * mix);
    } else if (adjacent(x, y)) rgb = shade;
    data.set([...rgb, 255], (y * W + x) * 4);
  }
  return data;
}

function seed(data, x, y) {
  const p = (y * W + x) * 4;
  return { x, y, target: { r: data[p], g: data[p + 1], b: data[p + 2] } };
}

function pick(data, seeds, extra = {}) {
  return buildConnectedSelectionAsync(data, W, H, {
    target: seeds[0].target, seeds, tolerance: 40, coverage: 70, edgeExpand: 0, ...extra
  });
}

(async () => {
  for (const [name, light, shade, noise] of [
    ['dark blue', [0, 34, 144], [3, 14, 68], [0, 2, 9]],
    ['dark burgundy', [144, 24, 45], [66, 11, 21], [9, 1, 3]]
  ]) {
    const data = makeScene(light, shade, noise);
    const brightPick = seed(data, 13, 24), shadowPick = seed(data, 49, 24);
    for (const selected of [brightPick, shadowPick]) {
      const mask = await pick(data, [selected]);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        assert.equal(Boolean(mask.weights[y * W + x]), panel(x, y), `${name} at ${x},${y} from seed ${selected.x}`);
      }
    }
    const other = seed(data, 61, 24);
    for (const edgeExpand of [0, 2]) {
      const left = await pick(data, [brightPick], { edgeExpand });
      const right = await pick(data, [other], { edgeExpand });
      const union = await pick(data, [brightPick, other], { edgeExpand });
      assert.ok(union.weights.every((w, p) => w === Math.max(left.weights[p], right.weights[p])));
      assert.equal(union.weights[24 * W + 53], 0, `${name}: same-hue near-black noise is not paint`);
    }
  }
  console.log('Dark chromatic paint: blue and burgundy gradients, near-black noise, Shift scopes PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
