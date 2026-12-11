const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const api = globalThis.ColorRangeRecolor;

async function verifyTouchingShadow() {
  const W = 30, H = 12;
  const data = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H).fill(255);
  const faces = new Uint32Array(W * H);
  for (let p = 0; p < weights.length; p++) {
    const x = p % W;
    const green = x < 11 ? 10 : x < 18 ? 10 + (x - 10) * 7 : 70;
    data.set([1, green, Math.round(green * 1.5), 255], p * 4);
    faces[p] = x < 15 ? 1 : 2;
  }
  const refs = await api.buildPaintReferencesAsync(data, W, H, weights, { faceIds: faces });
  assert.equal(refs[3], refs[25], 'two scopes with a continuous shaded tint share the lit paint reference');
}

verifyTouchingShadow().catch(error => { console.error(error); process.exitCode = 1; });
