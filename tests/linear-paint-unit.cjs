const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const api = globalThis.ColorRangeRecolor;

const linear = value => {
  const v = value / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
};
const encode = v => Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055));
const y = rgb => .2126 * linear(rgb[0]) + .7152 * linear(rgb[1]) + .0722 * linear(rgb[2]);
const colorAt = (bytes, p) => bytes.slice(p * 4, p * 4 + 3);
const swatch = [176, 194, 208];
const shades = [.12, .24, .42, .65, .84, 1];

async function repaint(base) {
  const W = 24, H = 11;
  const original = new Uint8ClampedArray(W * H * 4);
  const weights = new Uint8Array(W * H).fill(255);
  for (let p = 0; p < weights.length; p++) {
    const illumination = shades[Math.min(p % W, shades.length - 1)];
    original.set([...base.map(channel => encode(linear(channel) * illumination)), 255], p * 4);
  }
  weights[W] = 0;
  const out = original.slice();
  const references = await api.buildPaintReferencesAsync(original, W, H, weights);
  api.selectiveColorTransfer(out, W, H, weights, '#888888', { r: swatch[0], g: swatch[1], b: swatch[2] },
    { mode: 'paint', originalData: original, paintReferences: references });
  const probes = shades.map((_, x) => W * 5 + x);
  const sourceLit = y(colorAt(original, probes.at(-1)));
  const outLit = y(colorAt(out, probes.at(-1)));
  const source = probes.map(p => y(colorAt(original, p)) / sourceLit);
  const output = probes.map(p => y(colorAt(out, p)) / outLit);
  console.log('Linear paint ratios', JSON.stringify({ base, source, output, lit: [...colorAt(out, probes.at(-1))] }));
  assert.deepEqual(colorAt(out, W), colorAt(original, W), 'zero weights preserve source RGB');
  assert.ok(out.every((channel, k) => k % 4 !== 3 || channel === original[k]), 'preserve alpha');
  return { source, output, outLit };
}

function ramp(levels, anchor, replacement) {
  const data = Uint8ClampedArray.from(levels.flatMap(level => [level, level, level, 255]));
  api.selectiveColorTransfer(data, levels.length, 1, new Uint8Array(levels.length).fill(255), '#888888',
    replacement, { mode: 'paint', paintReferenceY: anchor });
  return levels.map((_, p) => [...colorAt(data, p)]);
}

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

(async () => {
  const faces = await Promise.all([repaint([31, 67, 110]), repaint([180, 168, 152])]);
  for (const face of faces) {
    assert.ok(Math.abs(face.outLit - y(swatch)) < .008, 'normally lit paint matches the chosen swatch');
    assert.ok(face.output.every((value, i) => Math.abs(value - face.source[i]) < .018),
      'full coverage preserves the original linear shadow-to-light ratios');
    assert.ok(face.output.every((value, i) => !i || value > face.output[i - 1]), 'shades keep their order');
  }
  assert.ok(faces[0].output.every((v, i) => Math.abs(v - faces[1].output[i]) < .025),
    'same lighting and swatch yield comparable shading on different source paints');

  const glint = ramp([72, 78, 84, 96, 110, 130, 170, 220, 255], 72, '#BBC6CF');
  const nearWhites = glint.filter(rgb => rgb.every(c => c >= 245)).length;
  console.log('Bright paint ramp', JSON.stringify(glint), 'near white', nearWhites);
  assert.ok(nearWhites <= 1, 'a small source highlight does not turn nearby middling levels into a white plateau');
  assert.ok(glint.slice(1).every((value, i) => y(value) > y(glint[i])), 'the highlight shoulder retains gradation');

  const low = ramp([0, 1, 2, 6, 10, 18, 22], 18, '#CFD5D9');
  assert.ok(y(low[2]) < y(low[5]) * .035, 'floor-level noise gain is limited');
  const blue = ramp([140, 147], 140, '#4164B0');
  assert.ok(Math.abs(linear(blue[0][0]) / linear(blue[0][2]) -
    linear(blue[1][0]) / linear(blue[1][2])) < .01, 'a diffuse highlight keeps the paint hue');
  await verifyTouchingShadow();
  console.log('Linear paint PASS: swatch, shadow ratio, high light rolloff, hue, low-light gain and protected pixels');
})().catch(error => { console.error(error); process.exitCode = 1; });
