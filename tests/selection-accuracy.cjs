'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

function load(file) {
  require(file);
  return globalThis.ColorRangeRecolor;
}
function fixture(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = at(x, y);
    if (color) data.set([...color, 255], 4 * (y * width + x));
  }
  return { width, height, data };
}
const ramp = (level) => [level - 10, level, level + 10];
const plate = fixture(148, 96, (x, y) => {
  if (x < 6 || x >= 140 || y < 6 || y >= 90) return null;
  if (x >= 90 && x < 92) return [32, 33, 34];
  return ramp(x >= 92 ? 150 : Math.max(67, 177 - Math.round((y - 6) * 1.45)));
});
const slots = fixture(158, 90, (x, y) => {
  if (x < 8 || x >= 150 || y < 8 || y >= 82) return null;
  if (x >= 74 && x <= 76) return [28, 29, 30];
  const level = 156 - Math.round((y - 8) * 0.65);
  return x < 74 ? ramp(level) : [level + 14, level - 5, level + 1];
});
const steps = fixture(220, 100, (x, y) => {
  if (x < 8 || x > 211 || y < 8 || y > 91) return null;
  // The image contains a continuous ramp and a wide lower band, not four disconnected swatches.
  const level = 242 - Math.round((x - 8) * 1.12);
  return [level, level, level];
});
const pigmentRamp = fixture(120, 38, (x, y) => {
  if (x < 6 || x >= 114 || y < 6 || y >= 32) return null;
  const shift = Math.max(0, x - 28);
  return [91 + shift, 140 - Math.round(shift * .46), 157 - Math.round(shift * .23)];
});
const cleaned = fixture(88, 64, (x, y) => {
  if (x === 68 && y === 42) return ramp(145); // disconnected speck
  if (x >= 50 && x <= 62 && y === 27) return ramp(145); // 1 px connection, all same paint
  if (x < 8 || x > 49 || y < 8 || y > 50) return null;
  if (x >= 34 && x <= 38 && y >= 37 && y <= 41) return null; // actual opening
  if (x === 28 && y === 30) return ramp(119); // single in-paint pore
  return ramp(145);
});

const base = { scope: 'local', coverage: 70, autoEdgeBand: true,
  allowGradualShading: true, localBoundaryModel: true, preciseSelection: true };
function select(kernel, frame, seeds, opts = {}) {
  seeds = seeds.map(([x, y]) => {
    const p = 4 * (y * frame.width + x);
    return { x, y, target: (frame.data[p] << 16) | (frame.data[p + 1] << 8) | frame.data[p + 2] };
  });
  return kernel.buildColorRangeMask(frame.data, frame.width, frame.height, {
    ...base, target: seeds[0].target, seeds, ...opts
  });
}
const at = (frame, result, x, y) => result.weights[y * frame.width + x];

function checks(kernel, label) {
  const shadow = select(kernel, plate, [[20, 10]], { tolerance: 45 });
  const dark = at(plate, shadow, 30, 75);
  const lit = at(plate, shadow, 30, 15);
  const other = Array.from({ length: 48 * 84 }, (_, i) =>
    at(plate, shadow, 92 + i % 48, 6 + Math.floor(i / 48)));
  assert.equal(lit, 255, label + ': lit face');
  assert.equal(dark, 255, label + ': smooth shadow beyond the ordinary light interval');
  assert.equal(other.filter(Boolean).length, 0, label + ': neighboring paint must not cross the seam');
  const tight = select(kernel, plate, [[20, 10]], { tolerance: 45, lightTolerance: 0 });
  assert.equal(at(plate, tight, 30, 75), 0, label + ': no bypass of light=0');

  const left = select(kernel, slots, [[20, 15]], { tolerance: 500 });
  const right = select(kernel, slots, [[110, 72]], { tolerance: 500 });
  const both = select(kernel, slots, [[20, 15], [110, 72]], { tolerance: 500 });
  assert.equal(at(slots, left, 110, 72), 0, label + ': the 500 setting must still respect a strong boundary');
  assert.deepEqual(both.weights, left.weights.map((w, i) => Math.max(w, right.weights[i])), label + ': independent seeds combine by maximum weight');

  const range = [10, 100, 300, 500].map(tolerance => select(kernel, steps, [[15, 46]], { tolerance }).count);
  console.log(label + ' range 10/100/300/500:', range.join(' / '));
  for (let i = 1; i < range.length; i++)
    assert.ok(range[i] >= range[i - 1] * 1.15, label + ': wider range adds at least 15% of this unsaturated fixture');
  const zeroHue = select(kernel, slots, [[20, 15]], { tolerance: 500, hueTolerance: 0 });
  assert.equal(at(slots, zeroHue, 110, 72), 0, label + ': hue=0 still rejects a different pigment');
  const pigmentStrict = select(kernel, pigmentRamp, [[20, 18]], { tolerance: 500, hueTolerance: 0 });
  const pigmentLoose = select(kernel, pigmentRamp, [[20, 18]], { tolerance: 500 });
  assert.equal(at(pigmentRamp, pigmentStrict, 100, 18), 0, label + ': continuous, almost isoluminant hue change is not shading');
  assert.equal(at(pigmentRamp, pigmentLoose, 100, 18), 255, label + ': hue 500 genuinely opens the hue arc');
  const cleanup = select(kernel, cleaned, [[18, 16]], { tolerance: 70, captureStages: true });
  assert.equal(at(cleaned, cleanup, 68, 42), 0, label + ': isolated speck stays out');
  assert.equal(at(cleaned, cleanup, 28, 30), 255, label + ': fill tiny matching pore');
  assert.equal(at(cleaned, cleanup, 36, 39), 0, label + ': preserve true opening');
  assert.equal(at(cleaned, cleanup, 61, 27), 255, label + ': preserve one-pixel geometry');
  assert.ok(Math.abs(cleanup.count - (42 * 43 - 25 + 13)) <= 6, label + ': intact main area');
  console.log(label + ' lit/shadow/neighbor weight:', lit, dark, Math.max(...other),
    '| low-light shadow:', at(plate, tight, 30, 75), '| union:', left.count, right.count, both.count,
    '| cleanup total/tiny hole/real opening/thin:', cleanup.count, at(cleaned, cleanup, 28, 30),
    at(cleaned, cleanup, 36, 39), at(cleaned, cleanup, 61, 27));
  return [shadow, tight, left, right, both, zeroHue, cleanup].map(r => r.weights);
}

const files = ['js/color-range-recolor.js', 'js/desktop/color-range-recolor.js'];
const [web, desktop] = files.map(file => load(resolve(__dirname, '..', file)));
assert.deepEqual(checks(web, 'web'), checks(desktop, 'desktop'));
const baseline = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (baseline) for (const [i, kernel] of [web, desktop].entries()) {
  const old = load(resolve(baseline, files[i]));
  for (const tolerance of [0, 10, 40, 100]) for (const frame of [plate, slots, steps, cleaned]) {
    const opts = { preciseSelection: false, tolerance };
    assert.deepEqual(select(kernel, frame, [[20, 16]], opts).weights,
      select(old, frame, [[20, 16]], opts).weights, 'legacy mask is byte-identical to the previous engine');
  }
  console.log(files[i] + ': 16 pre-change mask comparisons exact');
}


async function filePage() {
  const { chromium } = require('playwright');
  const { pathToFileURL } = require('node:url');
  const fs = require('node:fs');
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, offline: true, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
    await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href);
    const guide = page.locator('#onboardingDismiss');
    if (await guide.isVisible()) await guide.click();
    const png = await page.evaluate(({ data, width, height }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(data), width, height), 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { ...slots, data: Array.from(slots.data) });
    await page.locator('#fileInput').setInputFiles({ name: 'synthetic-plates.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.waitForFunction(() => __paint.state.name === 'synthetic-plates.png' && __paint.state.srcData && !__paint.state.processing);
    await page.locator('[data-workflow="recolor"]').first().click();
    await page.locator('#recolorAdvanced summary').click();
    assert.equal(await page.locator('#recolorPreciseSelection').isChecked(), true);
    for (const id of ['recolorTolerance','recolorHue','recolorSat','recolorLight'])
      assert.equal(await page.locator('#' + id).getAttribute('max'), '500');
    const setSlider = (id, value) => page.locator('#' + id).evaluate((el, value) => {
      el.value = value; el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await setSlider('recolorTolerance', 500);
    await page.locator('label').filter({ has: page.locator('#recolorSplitTolerance') }).click();
    assert.equal(await page.locator('#recolorLight').inputValue(), '500');
    await setSlider('recolorLight', 300);
    const ready = seeds => page.waitForFunction(seeds => {
      const r = __paint.recolor.state();
      return r.count && !r.maskPending && r.seeds.length === seeds;
    }, seeds);
    const count = () => page.evaluate(() => __paint.recolor.state().count);
    const pick = async (x, y) => {
      const point = await page.evaluate(([x, y]) => {
        const s = __paint.state, box = document.querySelector('#view').getBoundingClientRect();
        return [box.left + s.panX + (x + .5) * s.zoom, box.top + s.panY + (y + .5) * s.zoom];
      }, [x, y]);
      await page.mouse.click(...point);
    };
    await pick(20, 15);
    await ready(1);
    const first = await count();
    await page.waitForFunction(() => __paint.recolor.state().previewCount > 0);
    const mask = page.locator('#recolorShowMask');
    assert.equal(await mask.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => __paint.recolor.state().previewOn), true);
    await mask.click();
    assert.equal(await page.evaluate(() => __paint.recolor.state().overlayVisible), true);
    await mask.click();
    assert.equal(await page.evaluate(() => __paint.recolor.state().overlayVisible), false);
    await page.locator('#recolorAppendBtn').click();
    await pick(110, 70);
    await ready(2);
    const union = await count();
    assert.ok(union > first);
    if (process.env.PAINT_SELECTION_SCREENSHOT) await page.screenshot({ path: process.env.PAINT_SELECTION_SCREENSHOT });
    await page.locator('#recolorClearPoints').click();
    await ready(1);
    assert.equal(await count(), first);
    const before = await page.evaluate(() => [__paint.state.history.length, __paint.recolor.state().previewOn]);
    await page.locator('#recolorRepairBtnBar').click();
    await page.locator('#view').focus();
    await page.keyboard.press('e');
    assert.equal(await page.locator('#recolorRepairErase').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press(']');
    assert.equal(await page.locator('#recolorRepairDiameterVal').inputValue(), '18');
    await page.keyboard.press('e');
    assert.equal(await page.locator('#recolorRepairAdd').getAttribute('aria-pressed'), 'true');
    await page.locator('#recolorRepairDone').click();
    assert.deepEqual(await page.evaluate(() => [__paint.state.history.length, __paint.recolor.state().previewOn]), before);
    const download = page.waitForEvent('download');
    await page.evaluate(() => __paint.saveProject());
    const saved = JSON.parse(fs.readFileSync(await (await download).path()));
    assert.equal(saved.settings.recolor.preciseSelection, true);
    assert.equal(saved.settings.recolor.tolerance, 500);
    assert.equal(saved.settings.recolor.lightTolerance, 300);
    const reopen = async legacy => {
      if (legacy) {
        delete saved.settings.recolor.preciseSelection;
        saved.settings.recolor.tolerance = 40;
        delete saved.settings.recolor.hueTolerance;
        delete saved.settings.recolor.satTolerance;
        delete saved.settings.recolor.lightTolerance;
      }
      await page.evaluate(() => { window.previousImage = __paint.state.srcData; });
      await page.locator('#projectInput').setInputFiles({ name: 'synthetic.gundam-paint.json',
        mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
      await page.waitForFunction(() => __paint.state.srcData !== window.previousImage && !__paint.state.processing && !__paint.state.restoreInProgress);
      assert.equal(await page.locator('#recolorPreciseSelection').isChecked(), !legacy);
      assert.equal(await page.locator('#recolorTolerance').inputValue(), legacy ? '40' : '500');
    };
    await reopen(false);
    await reopen(true);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log('PASS offline file://, slider 500, selection overlay, append/clear (' + first + ' → ' + union + ' → ' + first +
      '), E and ] repair shortcuts, save 500/300, legacy mode restored; no network requests');
  } finally { await browser.close(); }
}

if (process.argv.includes('--browser')) filePage().catch(error => { console.error(error); process.exitCode = 1; });
