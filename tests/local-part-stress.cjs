const assert = require('node:assert/strict');
const baseline = process.argv.includes('--baseline');
require(baseline ? './local-part-fixtures/before-recolor.cjs' : '../js/color-range-recolor.js');
const { buildConnectedSelectionAsync, selectiveColorTransfer } = globalThis.ColorRangeRecolor;

// Each label comes from geometry, independently of the color of a pixel.
// The narrow blend zone is intentionally ungraded.
const scenes = [
  { name: 'soft gray diagonal', paint: [158, 155, 155], contrast: 26, angle: .51, texture: 2.5, feather: 4 },
  { name: 'blue on blue', paint: [68, 124, 199], contrast: 27, angle: -.76, texture: 2.5, feather: 4 },
  { name: 'olive on mottled field', paint: [143, 162, 104], contrast: 36, angle: .33, texture: 9, feather: 3, mottled: true },
  { name: 'pale clipped corner', paint: [226, 222, 231], contrast: 43, angle: .30, texture: 2, feather: 3, cx: 44, cy: 31, rx: 73, ry: 42 },
  { name: 'dark neutral texture', paint: [71, 71, 77], contrast: 23, angle: -.38, texture: 3, feather: 4 }
];

function makeScene(scene) {
  const W = 240, H = 184;
  const { cx = 120, cy = 92, rx = 54, ry = 35, angle, texture, feather, contrast, mottled, paint } = scene;
  const data = new Uint8ClampedArray(W * H * 4);
  const labels = new Uint8Array(W * H);
  const co = Math.cos(angle), si = Math.sin(angle);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x - cx) * co + (y - cy) * si, v = -(x - cx) * si + (y - cy) * co;
      const dx = Math.abs(u) - rx + 8, dy = Math.abs(v) - ry + 8;
      const distance = Math.hypot(Math.max(0, dx), Math.max(0, dy)) + Math.min(0, Math.max(dx, dy)) - 8;
      const blend = Math.max(0, Math.min(1, .5 - distance / feather));
      const noise = texture * Math.sin(x * .19 + y * .13) * Math.cos(x * .087 - y * .16);
      const background = noise + (mottled ? (y < H / 2 ? -10 : 13) + 8 * Math.sin(x * .03) : y * .038) - contrast;
      const shading = .14 * u + .20 * v;
      const p = y * W + x;
      data.set([...paint.map(channel => channel + blend * shading + (1 - blend) * background), 255], p * 4);
      labels[p] = distance < -4 ? 1 : distance > 4 ? 2 : 0;
    }
  }
  return { W, H, data, labels, cx, cy };
}

async function measure(scene, restricted = false) {
  const { W, H, data, labels, cx, cy } = makeScene(scene);
  const k = (cy * W + cx) * 4;
  const target = { r: data[k], g: data[k + 1], b: data[k + 2] };
  const mask = await buildConnectedSelectionAsync(data, W, H, {
    target, seeds: [{ x: cx, y: cy }], tolerance: 40, coverage: 70,
    restrict: restricted, regionMask: restricted ? Uint8Array.from(labels, label => +(label !== 2)) : null
  });
  const output = data.slice();
  selectiveColorTransfer(output, W, H, mask, target, '#B94232', {
    mode: 'paint', originalData: data, paintReferenceY: mask.paintReferenceY
  });
  let expected = 0, missed = 0, background = 0, falseBackground = 0, changedBackground = 0, framePaint = 0;
  for (let p = 0; p < labels.length; p++) {
    if (labels[p] === 1) {
      expected++;
      if (!mask.weights[p]) missed++;
      else if (p % W === 0 || p < W) framePaint++;
    }
    if (labels[p] === 2) {
      background++;
      if (mask.weights[p]) falseBackground++;
      const i = p * 4;
      if (output[i] !== data[i] || output[i + 1] !== data[i + 1] ||
          output[i + 2] !== data[i + 2] || output[i + 3] !== data[i + 3]) changedBackground++;
    }
  }
  return { expected, missed, background, falseBackground, changedBackground, framePaint, selected: mask.count, limited: !!mask.limited };
}

async function checkComplexOutline() {
  const W = 220, H = 220;
  const data = new Uint8ClampedArray(W * H * 4).fill(156);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) data[(y * W + x) * 4 + 3] = x % 2 || y % 2 ? 255 : 0;
  }
  const range = await buildConnectedSelectionAsync(data, W, H, {
    target: '#9c9c9c', seeds: [{ x: 1, y: 1 }], tolerance: 0, coverage: 0,
    restrict: true, regionMask: new Uint8Array(W * H).fill(1)
  });
  assert.equal(range.count, 36300);
  assert.ok(range.rangeOverlay, 'complex range needs an exact visual fallback instead of a truncated contour');
  for (let p = 0; p < range.weights.length; p++) {
    assert.equal(!!range.rangeOverlay[p * 4 + 3], !!range.weights[p]);
  }
}

(async () => {
  if (!baseline) await checkComplexOutline();
  const rows = [];
  for (const scene of scenes) {
    const result = await measure(scene);
    console.log('Local scene', scene.name, JSON.stringify(result));
    rows.push([scene, result]);
  }
  if (baseline) return;
  for (const [scene, result] of rows) {
    if (scene.mottled) {
      assert.ok(result.limited && result.falseBackground / result.background < .01, 'overlapping background remains local and asks for confirmation');
      const restricted = await measure(scene, true);
      assert.equal(restricted.falseBackground, 0, 'drawn limit protects overlapping background');
      assert.equal(restricted.changedBackground, 0);
      console.log('Local scene mottled with drawn limit', JSON.stringify(restricted));
    } else {
      assert.equal(result.falseBackground, 0, scene.name + ' avoids clear background');
      assert.equal(result.changedBackground, 0, scene.name + ' protected RGBA');
    }
    assert.ok(result.missed / result.expected <= .10, scene.name + ' retains at least 90% of the clearly painted face');
    if (scene.cx) assert.ok(result.framePaint > 50, 'a cropped face keeps paint at the image frame');
  }
  console.log('Local scenes: soft diagonal, same-family blue, mottled backdrop, crop, dark texture, complex mask display PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
