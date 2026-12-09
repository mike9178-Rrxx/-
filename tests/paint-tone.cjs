'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

const W = 68, H = 38;
const H58 = 0xa8a221, BLUE = 0x4069a9;
const decode = n => n <= 10.31475 ? n / 3294.6 : ((n / 255 + .055) / 1.055) ** 2.4;
const encode = n => 255 * (n <= .0031308 ? n * 12.92 : 1.055 * n ** (1 / 2.4) - .055);
const rgb = (a, p) => Array.from(a.slice(4 * p, 4 * p + 3));
const y = color => .2126 * decode(color[0]) + .7152 * decode(color[1]) + .0722 * decode(color[2]);
const y8 = color => encode(y(color));
const swatchY = y([168, 162, 33]);
const ix = (x, y) => y * W + x;
const core = (x, y) => x >= 5 && x < W - 5 && y >= 4 && y < H - 4;

function frame(at) {
  const pixels = new Uint8ClampedArray(W * H * 4), weights = new Uint8Array(W * H);
  for (let v = 0; v < H; v++) for (let x = 0; x < W; x++) {
    const p = ix(x, v);
    const rgb = at(x, v);
    pixels.set([...rgb, 255], p * 4);
    weights[p] = core(x, v) ? 255 : 0;
  }
  return { pixels, weights };
}
const gradient = frame((x, y) => {
  const l = core(x, y) ? 22 + Math.round((x - 5) * 226 / (W - 11)) : 20;
  return [l, l, l];
});
const noisy = frame((x, y) => {
  if (!core(x, y)) return [24,27,30];
  // Alternating small camera noise over a surface; the seam itself is a hard luminance step.
  const base = x < 35 ? 179 : 212;
  const n = ((x + y) % 2 ? 5 : -5) + (Math.floor(x/4) % 2 ? 2 : -2);
  return [base + n, base + n, base + n];
});
const highlight = frame((x, y) => {
  const b = x >= 22 && x < 33 && y >= 12 && y < 24 ? 248 : 194;
  return [b, b, b];
});
const load = file => { require(file); return globalThis.ColorRangeRecolor; };
const run = (kernel, frame, finish, extra = {}, swatch = H58, formal = frame.pixels) => {
  const out = formal.slice();
  kernel.selectiveColorTransfer(formal, W, H, { weights: frame.weights, surfaceWeights: frame.weights }, 0xc2c2c2, swatch,
    { out, mode: 'paint', referenceSpace: 'photo', paintFinish: finish,
      originalData: frame.pixels, paintReferenceY: 194, ...extra });
  return out;
};
const deviation = (data, x0, x1, y0, y1) => {
  const l = [];
  for (let v = y0; v <= y1; v++) for (let x = x0; x <= x1; x++) l.push(y8(rgb(data, ix(x, v))));
  const avg = l.reduce((s, a) => s + a, 0) / l.length;
  return Math.sqrt(l.reduce((s, a) => s + (a - avg) ** 2, 0) / l.length);
};

function check(kernel, label) {
  const before = run(kernel, gradient, false), after = run(kernel, gradient, true);
  const dark = ix(7, 19), lit = ix(W - 7, 19);
  const ratios = [before, after].map(out => y(rgb(out, dark)) / swatchY);
  const span = y8(rgb(after, lit)) - y8(rgb(after, dark));
  console.log(label + ' H58 shadow / swatch:', ratios.map(x => x.toFixed(3)).join(' → '), 'linear; light-shadow sRGB:', span.toFixed(1));
  assert.ok(ratios[1] >= .25 && ratios[1] <= .4, 'dark paint is present, not black or foggy');
  assert.ok(span >= 30, 'retain a visible lighting gradient');
  assert.ok(Math.max(...rgb(after, lit)) < 250, 'no clipping on the bright end');

  const noiseOld = run(kernel, noisy, false), noiseNew = run(kernel, noisy, true);
  const oldSigma = deviation(noiseOld, 9, 28, 8, 29), newSigma = deviation(noiseNew, 9, 28, 8, 29);
  assert.ok(newSigma < oldSigma * .72, 'reduce luminance noise without averaging the seam');
  assert.ok(y8(rgb(noiseNew, ix(35,19))) - y8(rgb(noiseNew, ix(34,19))) > 15, 'hard seam stays between the same two pixels');
  for (let v = 0; v < H; v++) for (let x = 0; x < W; x++)
    if (!core(x,v)) assert.deepEqual(rgb(noiseNew, ix(x,v)), rgb(noisy.pixels, ix(x,v)), 'support does not extend the mask');

  const foil = ix(25, 16);
  const applied = run(kernel, highlight, true);
  const repainted = run(kernel, highlight, true, { replacePhotoPaint: true }, BLUE, applied);
  assert.ok(highlight.weights[foil] > 0);
  assert.ok(applied[4*foil] - applied[4*foil+2] > 65, 'a selected near-white face receives H58');
  assert.ok(repainted[4*foil+2] - repainted[4*foil] > 45, 'a second coat updates the same white face');

  assert.deepEqual(run(kernel, noisy, true, { mode: 'luminance' }), run(kernel, noisy, false, { mode: 'luminance' }));
  console.log(label + ' noise sRGB sigma:', oldSigma.toFixed(2), '→', newSigma.toFixed(2),
    '| white:', rgb(highlight.pixels, foil), '→', rgb(applied, foil), '→', rgb(repainted, foil));
  return [after, noiseNew, applied, repainted];
}
const files = ['js/color-range-recolor.js', 'js/desktop/color-range-recolor.js'];
assert.deepEqual(...files.map(f => check(load(resolve(__dirname, '..', f)), f)));

function checkCorrection() {
  require(resolve(__dirname, '../js/recolor-correction.js'));
  const render = globalThis.PhotoRecolorCorrection.renderPatch;
  const p = ix(25, 16), bounds = { x0:25, y0:16, x1:25, y1:16 };
  const stalled = { W, H, original: highlight.pixels, before: highlight.pixels, target: 0xc2c2c2, replacement: H58,
    mode: 'paint', paintFinish: true, paintReferenceY: 194, fixedLightReference: true,
    appliedWeights: highlight.weights, entry: { idx: new Uint32Array(0), new: new Uint32Array(0) } };
  const healed = render(stalled, bounds, () => 255, () => 255, { precise: true });
  assert.ok(healed.pixels[0] - healed.pixels[2] > 65, 'an explicit full repair re-renders stale white coverage');
  const protectedPatch = render(stalled, bounds, () => 255, () => 0, { precise: true });
  assert.deepEqual(Array.from(protectedPatch.pixels), [248,248,248,255], 'the photo-protection gate can still deny a stroke');
  console.log('Stale full-coverage white repaired:', Array.from(healed.pixels.slice(0, 3)));
}
checkCorrection();

async function checkPaintPage(page, screenshot) {
  const guide = page.locator('#onboardingDismiss');
  if (await guide.isVisible()) await guide.click();
  const png = await page.evaluate(({ W, H, rgba }) => {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    c.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(rgba), W, H), 0, 0);
    return c.toDataURL('image/png').split(',')[1];
  }, { W, H, rgba: Array.from(highlight.pixels) });
  await page.locator('#fileInput').setInputFiles({
    name: 'synthetic-white-highlight.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64')
  });
  await page.waitForFunction(() => __paint.state.name === 'synthetic-white-highlight.png' &&
    __paint.state.srcData && !__paint.state.processing);
  await page.locator('[data-workflow="recolor"]').first().click();
  const pick = async () => {
    const point = await page.evaluate(() => {
      const s = __paint.state, box = document.querySelector('#view').getBoundingClientRect();
      return [box.left + s.panX + 25.5 * s.zoom, box.top + s.panY + 16.5 * s.zoom];
    });
    await page.mouse.click(...point);
    await page.waitForFunction(() => {
      const r = __paint.recolor.state(), state = __paint.state;
      return !r.maskPending && r.count > 0 && state.recolor.weights[16*state.W+25];
    });
  };
  const pixel = () => page.evaluate(() => __paint.recolorPixel(25, 16));
  const protection = page.locator('#photoProtectionPanel');
  await pick();
  if (!await protection.evaluate(el => el.open)) await protection.locator('summary').click();
  await page.locator('#photoProtectionName').fill('Synthetic highlight');
  await page.locator('#protectPhotoRange').click();
  const toggle = page.getByRole('checkbox', { name: '启用保护：Synthetic highlight' });
  assert.equal(await toggle.isChecked(), true);
  await page.evaluate(() => __paint.setColor('#A8A221'));
  await page.evaluate(() => __paint.recolor.apply());
  assert.deepEqual(await pixel(), { r:248, g:248, b:248, a:255 }, 'explicit protection keeps an already selected white pixel');
  await toggle.uncheck();

  // Simulate an older project: a coat claims coverage but the visible white
  // pixel still equals the original. This is synthetic metadata, not a user file.
  await page.evaluate(() => {
    const s = __paint.state, p = 16*s.W+25;
    s.recolor.paintCoats ||= new Uint32Array(s.W*s.H);
    s.recolor.materialWeights ||= new Uint8Array(s.W*s.H);
    s.recolor.paintCoats[p] = 255 * 0x1000000 + 0xa8a221;
    s.recolor.materialWeights[p] = 255;
  });
  await page.locator('#recolorPreviewBtnBar').click();
  await page.waitForFunction(() => __paint.recolor.state().previewOn && __paint.recolor.state().previewCount > 0);
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.evaluate(() => __paint.recolor.apply());
  const coated = await pixel();
  assert.ok(coated.r - coated.b > 65, 'same-swatch stale metadata does not block a selected highlight');

  await page.evaluate(() => __paint.setColor('#4069A9'));
  await pick();
  await page.evaluate(() => __paint.recolor.apply());
  const recoated = await pixel();
  assert.ok(recoated.b - recoated.r > 45, 'the same formerly-white pixel can be painted again');
  return { protectedPixel: [248,248,248], H58: coated, nextCoat: recoated };
}

async function browser() {
  const { chromium } = require('playwright');
  const { pathToFileURL } = require('node:url');
  const browser = await chromium.launch({ channel:'msedge', headless:true, args:['--disable-background-networking'] });
  try {
    const context = await browser.newContext({ viewport:{width:1600,height:1000}, offline:true });
    const page = await context.newPage(), errors = [], external = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if(/^https?:/.test(r.url())) external.push(r.url()); });
    await page.goto(pathToFileURL(resolve(__dirname,'../index.html')).href);
    console.log('PASS offline actual protection, preview, app apply and repaint:', JSON.stringify(await checkPaintPage(page, process.env.PAINT_TONE_SCREENSHOT)));
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally { await browser.close(); }
}
if(require.main === module && process.argv.includes('--browser')) browser().catch(e => { console.error(e); process.exitCode=1; });
module.exports = { checkPaintPage };
