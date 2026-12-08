const assert = require('node:assert/strict');
const path = require('node:path');
require(require.main === module && process.argv[2] ? path.resolve(process.argv[2]) : '../js/color-range-recolor.js');
const { buildPaintReferencesAsync, selectiveColorTransfer } = globalThis.ColorRangeRecolor;

const W = 72, H = 18, split = 36;
const at = (x, y = 9) => y * W + x;
const mask = new Uint8Array(W * H).fill(255);
const faces = mask.map((_, p) => p % W < split ? 1 : 2);
const linear = c => c <= 10 ? c / 3294.6 : ((c / 255 + .055) / 1.055) ** 2.4;
const light = (bytes, p) => .2126 * linear(bytes[4*p]) + .7152 * linear(bytes[4*p+1]) +
  .0722 * linear(bytes[4*p+2]);

function original(seam) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < mask.length; p++) {
    const x = p % W;
    // The last two samples of each side have the same value. A one-pixel
    // derivative cannot tell a noisy diffuse ramp from a contact highlight.
    const level = x < split - 2 ? Math.max(2, 22 - 3 * (split - 2 - x)) :
      x >= split + 2 ? Math.min(78, 22 + 3 * (x - split - 1)) : 22;
    const g = seam && Math.abs(x - split + .5) <= 6 ? 8 : level;
    data.set([0, g, Math.round(g * 1.45), 255], p * 4);
  }
  return data;
}

async function deepShadow() {
  const source = original(false);
  const refs = await buildPaintReferencesAsync(source, W, H, mask, { faceIds: faces });
  const dark = at(split-4), lit = at(split+4);
  const control = await buildPaintReferencesAsync(source, W, H, mask.map((v,p) => faces[p] === 2 ? v : 0));
  assert.equal(refs[dark], control[lit], 'a low-chroma shadow follows the supported lit body of the same material');
  for (const swatch of ['#8058A8', '#BBC6CF']) {
    const output = source.slice();
    selectiveColorTransfer(output, W, H, mask, '#003044', swatch, { mode:'paint', paintReferences:refs });
    assert.ok(light(output, dark) < light(output, lit), 'the covered shadow stays darker for ' + swatch);
  }
  const seam = original(true);
  const separate = await buildPaintReferencesAsync(seam, W, H, mask, { faceIds: faces });
  assert.notEqual(separate[dark], separate[lit], 'flat contact alone cannot merge unsupported surface references');

  const shadowMask = mask.map((v, p) => p % W <= split + 3 ? v : 0);
  const only = await buildPaintReferencesAsync(source, W, H, shadowMask);
  assert.ok(only[dark] > 20 * 256, 'a near-black pick can read a supported rise into adjacent unselected paint');
  assert.equal(only[lit], 0, 'surrounding evidence cannot paint an unselected pixel');
  const blocked = await buildPaintReferencesAsync(source, W, H, shadowMask, { regionMask: shadowMask });
  assert.ok(blocked[dark] < 12 * 256, 'a user limit prevents borrowing from outside it');
  const flat = source.slice();
  for (let p = 0; p < shadowMask.length; p++) {
    if (shadowMask[p]) flat.set([3, 7, 9, 255], p * 4);
  }
  const flatRefs = await buildPaintReferencesAsync(flat, W, H, shadowMask);
  assert.equal(flatRefs[dark], 6 * 256, 'uniform dark paint beside a brighter surface retains its own diffuse level');
}

async function coloredMaterialAndReflection(referenceSpace) {
  const data = new Uint8ClampedArray(W * H * 4), owners = new Uint8Array(W * H);
  const weights = new Uint8Array(W * H).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = at(x, y);
    const level = Math.max(86, Math.min(176, 129 + (x-23)*6));
    let rgb = [level, .72 * level, .45 * level];
    owners[p] = x <= 23 ? 1 : 2;
    if (x >= 53) {
      rgb = [34, 63, 112]; // A blue insert meets the other paint at a hard seam.
      owners[p] = 3;
    } else if (x === 41 && y >= 7 && y <= 11) {
      rgb = [246, 230, 219]; // A small source reflection on the normally lit face.
    }
    data.set([...rgb, 255], 4 * p);
  }
  const refs = await buildPaintReferencesAsync(data, W, H, weights, { faceIds: owners, referenceSpace });
  const [shade, bevel, lit, glint, insert] = [10, 24, 36, 41, 58].map(x => at(x));
  assert.equal(refs[shade], refs[bevel]);
  assert.equal(refs[shade], refs[lit], 'the occluded and normally lit amber paint share diffuse exposure');
  assert.notEqual(refs[lit], refs[insert], 'the blue insert keeps its own material reference');
  for (const swatch of ['#934672', '#C4CBD9']) {
    const output = data.slice();
    selectiveColorTransfer(output, W, H, weights, '#945E46', swatch, { mode: 'paint', paintReferences: refs });
    const levels = [shade, bevel, lit, glint].map(p => light(output,p));
    assert.ok(levels.every((value,i) => !i || value > levels[i-1]), 'lit amber, bevel, occlusion and reflection keep their order');
    const mid = Buffer.from(swatch.slice(1), 'hex');
    assert.ok(mid.every((channel,i) => Math.abs(channel - output[4*lit+i]) <= 1), 'normal diffuse paint reaches the swatch');
    for (let p = 0; p < weights.length; p++) {
      if (owners[p] !== 2 || light(data, p) >= light(data, glint)) continue;
      assert.ok(light(output, p) < levels[3], 'only the source reflection reaches the glint level');
    }
  }
}

async function partialClipping(base, front = 'smooth', referenceSpace) {
  const data = new Uint8ClampedArray(W * H * 4);
  const encoded = v => Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1/2.4) - .055));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const position = Math.abs(x - split + .5) <= 1.5 ? split - .5 : x;
    let shoulder = Math.max(0, Math.min(.5, (position-16)/70));
    if (front !== 'smooth') shoulder = x < split ? 0 : .10 + (front === 'printed' ? 0 : Math.min(.50,(x-split)/32));
    const rgb = base.map(v => encoded(Math.min(1, linear(v) + shoulder)));
    if (front === 'groove' && x === split - 1) rgb.fill(14);
    if (front === 'dyed stripe' && x >= split) {
      const low = base.indexOf(Math.min(...base));
      rgb[low] = base[low]; // Only one secondary channel brightens in this dye.
    }
    data.set([...rgb, 255],4 * at(x,y));
  }
  const refs = await buildPaintReferencesAsync(data, W, H, mask, {faceIds:faces,referenceSpace});
  const diffuse = at(8), boundary = at(split), bright = at(58);
  if (front === 'printed' || front === 'groove' || front === 'dyed stripe') {
    assert.notEqual(refs[diffuse], refs[bright], `${front} on ${base} keeps independent paint (${referenceSpace || 'selected faces'})`);
    return;
  }
  assert.equal(refs[diffuse], refs[bright], `${front} reflection on ${base} shares diffuse exposure (${referenceSpace || 'selected faces'})`);
  const diffuseOnly = await buildPaintReferencesAsync(data,W,H,mask.map((v,p) => faces[p] === 1 ? v : 0),{referenceSpace});
  assert.equal(refs[diffuse], diffuseOnly[diffuse], 'a broad reflection cannot displace the supported diffuse reference');
  const output = data.slice();
  selectiveColorTransfer(output,W,H,mask,'#888888','#74558C',{mode:'paint',paintReferences:refs});
  assert.ok(light(output,bright) > light(output,boundary) && light(output,boundary) > light(output,diffuse), 'reflectance rises across pick owners');
  const [r,g,b] = output.subarray(4*bright,4*bright+3);
  assert.ok(b > r && r > g, 'the strongest source reflection retains the replacement hue');
}

async function smallFragment() {
  const cropped = mask.slice(), sameOwner = faces.slice(), src = new Uint8ClampedArray(W*H*4);
  // The lit pigment continues into the shadow. A full-weight speck of the
  // original pick is separated from its main body by one unpainted pixel.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const g = Math.min(75, Math.max(15, 27 + (split - x) * 3));
    src.set([2, g, g*1.5, 255], 4*at(x,y));
    if (x >= split) cropped[at(x,y)] = 0;
  }
  const tiny = at(split + 1), gap = at(split);
  cropped[tiny] = 255;
  sameOwner[tiny] = 1;
  const refs = await buildPaintReferencesAsync(src,W,H,cropped,{faceIds:sameOwner});
  assert.equal(refs[tiny], refs[at(8)], 'a detached full-weight pixel cannot self-normalize amid nearby paint from its parent pick');
  assert.equal(refs[gap],0);
  src.set([3,2,2,255],gap*4);
  const cut = await buildPaintReferencesAsync(src,W,H,cropped,{faceIds:sameOwner});
  assert.notEqual(cut[tiny],cut[at(8)], 'a dark groove blocks borrowing across the gap');
}

async function run() {
  await deepShadow();
  await smallFragment();
  for (const referenceSpace of [undefined,'photo']) {
    await coloredMaterialAndReflection(referenceSpace);
    for (const base of [[219,41,27],[34,59,228],[93,224,47]]) {
      for (const front of ['smooth','sharp','printed','groove','dyed stripe']) await partialClipping(base,front,referenceSpace);
    }
    await partialClipping([240,176,28], 'sharp',referenceSpace); // Two channels clip farther inside the reflection.
  }
  console.log('Light fidelity PASS: near-black and midtone shadows, bright swatch, source reflection, material seam and protected region');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
