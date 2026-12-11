'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

const W = 68, H = 38;
const H58 = 0xa8a221;
require('../js/color-range-recolor.js');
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
const highlight = frame((x, y) => {
  const b = x >= 22 && x < 33 && y >= 12 && y < 24 ? 248 : 194;
  return [b, b, b];
});
function checkCorrection() {
  require(resolve(__dirname, '../js/recolor-correction.js'));
  const render = globalThis.PhotoRecolorCorrection.renderPatch;
  const bounds = { x0:25, y0:16, x1:25, y1:16 };
  const stalled = { W, H, original: highlight.pixels, before: highlight.pixels, target: 0xf8f8f8, replacement: H58,
    appliedWeights: new Uint8Array(W * H), entry: { idx: new Uint32Array(0), new: new Uint32Array(0) } };
  const healed = render(stalled, bounds, () => 255, () => 255, { precise: true });
  assert.ok(healed.pixels[0] - healed.pixels[2] > 65, 'an explicit full repair colors a previously missed white pixel');
  const protectedPatch = render(stalled, bounds, () => 255, () => 0, { precise: true });
  assert.deepEqual(Array.from(protectedPatch.pixels), [248,248,248,255], 'the photo-protection gate can still deny a stroke');
  const applied = highlight.pixels.slice();
  const position = ix(25, 16);
  applied.set(healed.pixels, position * 4);
  const erased = render({ ...stalled, applied, appliedWeights: highlight.weights }, bounds, () => 127, () => 255);
  // Erasing a solid coat to partial coverage keeps a linear-light boundary.
  const linear = v => v <= 10.31475 ? v / 3294.6 : ((v / 255 + .055) / 1.055) ** 2.4;
  const sRGB = v => Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055));
  const expected = [168, 162, 33].map(v => sRGB(linear(248) * (128 / 255) + linear(v) * (127 / 255)));
  assert.deepEqual(Array.from(erased.pixels), [...expected, 255], 'correction eraser blends coat and underlayer in linear light');
  console.log('Previously missed white pixel repaired:', Array.from(healed.pixels.slice(0, 3)));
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
  const browser = await chromium.launch({ channel:process.env.PAINT_TEST_BROWSER || 'msedge', headless:true, args:['--disable-background-networking'] });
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
