const assert = require('node:assert/strict');
require(process.argv.includes('--baseline') ? './contour-fixtures/before-recolor.cjs' : '../js/color-range-recolor.js');

const C = globalThis.ColorRangeRecolor;
const W = 192, H = 124;
const at = (x, y) => y * W + x;
const data = new Uint8ClampedArray(W * H * 4);

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    // A curved highlight band runs the length of a dark painted shaft.
    const shaft = x >= 18 && x <= 171 && y >= 49 && y <= 71;
    let rgb = [215, 216, 220];
    if (shaft) {
      const lift = x >= 26 && x <= 164 ? [0, 0, 0, 0, 7, 21, 36, 51, 66, 78, 66, 51, 36, 21, 7, 0][y - 49] || 0 : 0;
      rgb = [78 + lift, 79 + lift, 75 + lift];
    }
    // A genuine hole, a rail-thin tip and a separate part.
    if (x >= 96 && x <= 105 && y >= 63 && y <= 68) rgb = [18, 18, 18];
    if (x >= 12 && x < 18 && y === 66) rgb = [78, 79, 75];
    if (x >= 176 && x < 188 && y >= 49 && y <= 71) rgb = [78, 79, 75];
    data.set([...rgb, 255], at(x, y) * 4);
  }
}

async function main() {
  const selection = await C.buildConnectedSelectionAsync(data, W, H, {
    target: '#4E4F4B', seeds: [{ x: 40, y: 66 }], tolerance: 40, coverage: 70,
    edgeExpand: 0, antialias: false
  });
  const stripe = Array.from({ length: 120 }, (_, x) => selection.weights[at(x + 35, 58)]);
  console.log('Full highlight stripe pixels', stripe.filter(w => w === 255).length, '/', stripe.length);
  assert.ok(stripe.every(w => w === 255), 'bracketed highlight has continuous full coverage');
  assert.equal(selection.weights[at(12, 66)], 255, 'keep a real one-pixel tip');
  assert.equal(selection.weights[at(100, 65)], 0, 'keep a real opening');
  assert.equal(selection.weights[at(181, 58)], 0, 'never join a separate part');
  assert.equal(selection.weights[at(75, 48)], 0, 'leave the backdrop alone');
  const exclusionMask = new Uint8Array(W * H);
  exclusionMask[at(83, 58)] = 1;
  const restricted = await C.buildConnectedSelectionAsync(data, W, H, {
    target: '#4E4F4B', seeds: [{ x: 40, y: 66 }], exclusionMask, antialias: false
  });
  assert.equal(restricted.weights[at(83, 58)], 0, 'hold the explicit exclusion through stripe recovery');

  const reflective = new Uint8ClampedArray(W * H * 4);
  const substrate = [159, 134, 99], highlight = [247, 241, 232];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const face = x >= 29 && x <= 151 && y >= 28 && y <= 91;
    const amount = Math.min(1, Math.max(0, (x - 58) / 66));
    let rgb = face ? substrate.map((v, i) => v + amount * (highlight[i] - v)) : [125, 157, 188];
    if (x >= 91 && x <= 99 && y >= 41 && y <= 52) rgb = [255, 255, 255];
    if (x >= 127 && x <= 133 && y >= 69 && y <= 76) rgb = [15, 16, 15];
    reflective.set([...rgb, 255], at(x, y) * 4);
  }
  const reflection = await C.buildConnectedSelectionAsync(reflective, W, H, {
    target: '#9F8663', seeds: [{ x: 52, y: 70 }], tolerance: 40, coverage: 70,
    edgeExpand: 0, antialias: false
  });
  assert.equal(reflection.weights[at(125, 56)], 255, 'join a bright reflection that still carries the same hue');
  assert.equal(reflection.weights[at(95, 46)], 0, 'neutral clipping alone cannot select a white decal');
  assert.equal(reflection.weights[at(129, 73)], 0, 'preserve an opening in the bright surface');
  assert.equal(reflection.weights[at(155, 60)], 0, 'do not follow a brighter paint surface onto the background');

  const bridge = new Uint8ClampedArray(reflective.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const part = x >= 20 && x <= 182 && y >= 34 && y <= 92;
    const exposure = x <= 128 ? Math.min(1, Math.max(0, (x - 32) / 93)) : (186 - x) / 58;
    const seam = x === 129 ? 6 : 0;
    const rgb = part ? substrate.map((v, i) => v + exposure * (highlight[i] - v) - seam) : [100, 159, 201];
    bridge.set([...rgb, 255], at(x, y) * 4);
  }
  const protectedSlope = await C.buildConnectedSelectionAsync(bridge, W, H, {
    target: '#9F8663', seeds: [{ x: 26, y: 60 }], tolerance: 40, coverage: 70,
    edgeExpand: 0, antialias: false, captureStages: true
  });
  assert.equal(protectedSlope.weights[at(125, 60)], 255, 'restore the confirmed highlight on this side of the crease');
  assert.equal(protectedSlope.coreWeights[at(125, 60)], 0, 'a recovered reflection is not a core pixel');
  assert.equal(protectedSlope.stages.repaired[at(125, 60)], 0, 'a recovered reflection does not seed hole or edge repair');
  assert.equal(protectedSlope.weights[at(145, 60)], 0, 'a bright ramp must stop at the weak crease and descending adjacent slope');
  assert.equal(protectedSlope.weights[at(175, 60)], 0, 'a reflection must not open a new ordinary paint region');

  // A lightly tinted sample stays tied to its own pigments even if the
  // adjoining (darker) material is reached through many individually small steps.
  const tinted = new Uint8ClampedArray(reflective.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const part = x >= 20 && x <= 169 && y >= 34 && y <= 92;
    const shade = Math.min(1, Math.max(0, (x - 116) / 23));
    let rgb = [100, 159, 201];
    if (part) rgb = [164 - 24 * shade, 138 - 59 * shade, 151 - 64 * shade];
    tinted.set([...rgb, 255], at(x, y) * 4);
  }
  const tintedPaint = await C.buildConnectedSelectionAsync(tinted, W, H, {
    target: '#A48A97', seeds: [{ x: 32, y: 60 }], tolerance: 40, coverage: 70,
    edgeExpand: 0, antialias: false
  });
  assert.equal(tintedPaint.weights[at(105, 60)], 255, 'preserve the lightly tinted paint');
  assert.equal(tintedPaint.weights[at(145, 60)], 0, 'stronger tint in shade is not this paint');
  for (let y = 34; y <= 92; y++) for (let x = 20; x < 116; x++) {
    const exposure = 1 - .25 * Math.max(0, (x - 40) / 76);
    tinted.set([...([164, 138, 151].map(v => v * exposure)), 255], at(x, y) * 4);
  }
  const shadedPaint = await C.buildConnectedSelectionAsync(tinted, W, H, {
    target: '#A48A97', seeds: [{ x: 32, y: 60 }], tolerance: 40, coverage: 70,
    edgeExpand: 0, antialias: false
  });
  assert.equal(shadedPaint.weights[at(105, 60)], 255, 'the same weakly tinted paint retains its gradual shadow');
  assert.equal(shadedPaint.weights[at(145, 60)], 0, 'a gradual paint shadow does not open the colored neighboring part');

  // A broad light field agrees with the specular hue, but its tonal range
  // varies around the frame. Ordinary color still defines a local plate.
  const broadReflection = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const distance = Math.hypot(x - 96, y - 62);
    const bright = [230, 226, 219];
    const lift = Math.max(0, Math.min(1, (distance - 17) / 55));
    const exposure = lift * 24 * Math.cos((y - 62) / 20);
    broadReflection.set([...substrate.map((v, i) => v + lift * (bright[i] - v) + exposure), 255], at(x, y) * 4);
  }
  const bounded = await C.buildConnectedSelectionAsync(broadReflection, W, H, {
    target: '#9F8663', seeds: [{ x: 96, y: 62 }], tolerance: 40, coverage: 70,
    edgeExpand: 0, antialias: false
  });
  assert.equal(bounded.weights[at(137, 62)], 255, 'discard a frame-wide reflection without collapsing the local plate');
  assert.equal(bounded.weights[at(181, 62)], 0, 'a broadly illuminated backdrop does not become part of the face');
  assert.ok(bounded.limited, 'discarding a frame-wide reflection gives an uncertainty hint');
  console.log('Contour range PASS: bright connected shaft, narrow tip, real opening, exclusion and adjacent component');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
