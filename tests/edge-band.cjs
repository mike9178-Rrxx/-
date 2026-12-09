'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

const paint = [146, 165, 172]; // #92A5AC, solid synthetic swatch
const black = [17, 20, 23];
const groove = [12, 8, 15];
const narrow = [.64, .42, .21];
const wide = [.64, .51, .39, .27, .15];
const mix = (base, amount) => paint.map((v, i) => Math.round(base[i] + amount * (v - base[i])));

function fixture(amounts, notch = false, slope = 0) {
  const width = 112, height = 64, start = 42;
  const data = new Uint8ClampedArray(width * height * 4);
  const outside = notch ? groove : black;
  const edgeAt = y => start + Math.floor((y - 30) * slope);
  for (let y = 7; y < height - 7; y++) for (let x = 7; x < width - 7; x++) {
    const d = x - edgeAt(y);
    let color = paint;
    if (d >= 0) {
      if (d < amounts.length) color = mix(outside, amounts[d]);
      else if (!notch || d === amounts.length) color = outside;
      else if (d <= amounts.length * 2) color = mix(outside, amounts[amounts.length * 2 - d]);
    }
    data.set([...color, 255], 4 * (y * width + x));
  }
  return { width, height, data, start, edgeAt };
}
const narrowPlate = fixture(narrow);
const widePlate = fixture(wide);
const engraved = fixture(narrow, true);
const angledEngraving = fixture(narrow, true, .5);
const opts = { target: 0x92a5ac, seeds: [{ x: 20, y: 30, target: 0x92a5ac }], tolerance: 10,
  coverage: 70, scope: 'local', preciseSelection: true, localBoundaryModel: true,
  allowGradualShading: true, autoEdgeBand: true };
const load = file => { require(file); return globalThis.ColorRangeRecolor; };
const select = (kernel, frame, edgeExpand, extra = {}) =>
  kernel.buildColorRangeMask(frame.data, frame.width, frame.height, { ...opts, edgeExpand, ...extra });
const get = (frame, result, x, y = 30) => result.weights[y * frame.width + x];
const row = (frame, result, size, y = 30) => Array.from({ length: size }, (_, i) => get(frame, result, frame.edgeAt(y) + i, y));

function check(kernel, label) {
  const three = select(kernel, narrowPlate, 3);
  const [a, b, c] = row(narrowPlate, three, 3);
  console.log(label + ' 3px transition:', a, b, c);
  assert.ok(a > b && b > c && c > 0 && a < 255, label + ': weighted neutral transition');
  for (const frame of [engraved, angledEngraving]) {
    const cut = select(kernel, frame, 5, { seeds: [...opts.seeds, { ...opts.seeds[0], x: 87 }] });
    const grooveRow = row(frame, cut, 7);
    console.log(label + (frame === engraved ? ' straight' : ' angled') + ' groove:', grooveRow.join('/'));
    assert.equal(grooveRow[3], 0, label + ': dark groove untouched');
    assert.ok(grooveRow.every((w, i) => i === 3 || (w > 0 && w < 255)), label + ': smooth on both sides of the groove');
    for (let y = 15; y < 49; y++)
      assert.equal(get(frame, cut, frame.edgeAt(y) + 3, y), 0, label + ': groove remains dark along its length');
  }

  const atUserSettings = select(kernel, narrowPlate, 2, { tolerance: 132 });
  assert.deepEqual(row(narrowPlate, atUserSettings, 5), [163, 107, 0, 0, 0]);
  const crisp = fixture([]);
  assert.deepEqual(select(kernel, crisp, 5).weights, select(kernel, crisp, 0).weights,
    label + ': a crisp seam has no mixture and needs no repair');
  const blocked = new Uint8Array(widePlate.width * widePlate.height);
  for (let y = 7; y < widePlate.height - 7; y++) blocked[y * widePlate.width + widePlate.start + 1] = 1;
  assert.deepEqual(row(widePlate, select(kernel, widePlate, 5, { exclusionMask: blocked }), 5), [163, 0, 0, 0, 0],
    label + ': repair never crosses the protected strip');
  const two = select(kernel, widePlate, 2);
  const five = select(kernel, widePlate, 5);
  let extra = 0, spills = 0;
  for (let p = 0; p < five.weights.length; p++) {
    const x = p % widePlate.width, y = Math.floor(p / widePlate.width);
    const distance = x - widePlate.edgeAt(y);
    if (five.weights[p] && distance >= 5) spills++;
    assert.ok(five.weights[p] >= two.weights[p], label + ': wider repair is additive');
    if (five.weights[p] && !two.weights[p]) {
      extra++;
      assert.ok(distance >= 2 && distance < 5, label + ': 5px only adds mixed pixels beyond 2px');
    }
  }
  assert.deepEqual(row(widePlate, two, 5).slice(2), [0, 0, 0]);
  assert.ok(row(widePlate, five, 5).every((w, i, ws) => w > 0 && w < (i ? ws[i - 1] : 255)));
  assert.ok(extra >= 120, label + ': genuine extra transition coverage');
  assert.equal(spills, 0, label + ': pure black pixels untouched');
  console.log(label + ' 2px → 5px:', two.count, '→', five.count, '| weights:',
    row(widePlate, two, 5).join('/'), '→', row(widePlate, five, 5).join('/'),
    '| extra mixed / spill:', extra, '/', spills);
  return [three.weights, five.weights];
}
const files = ['js/color-range-recolor.js', 'js/desktop/color-range-recolor.js'];
const kernels = files.map(file => load(resolve(__dirname, '..', file)));
assert.deepEqual(check(kernels[0], 'web'), check(kernels[1], 'desktop'));

const baseline = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (baseline) for (const [i, kernel] of kernels.entries()) {
  const old = load(resolve(baseline, files[i]));
  for (const frame of [narrowPlate, widePlate, engraved, angledEngraving]) for (const depth of [0, 1, 2]) {
    for (const tolerance of [10, 132, 500]) {
      const legacy = { preciseSelection: false, tolerance };
      assert.deepEqual(select(kernel, frame, depth, legacy).weights, select(old, frame, depth, legacy).weights);
    }
  }
  console.log(files[i] + ': 36 legacy mask comparisons exact');
}


async function checkPage(page, screenshotPath, saveRoundTrip) {
  const fs = require('node:fs');
  const guide = page.locator('#onboardingDismiss');
  if (await guide.isVisible()) await guide.click();
  const png = await page.evaluate(({ width, height, data }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(data), width, height), 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  }, { width: widePlate.width, height: widePlate.height, data: Array.from(widePlate.data) });
  await page.locator('#fileInput').setInputFiles({
    name: 'synthetic-transition.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64')
  });
  await page.waitForFunction(() => __paint.state.name === 'synthetic-transition.png' &&
    __paint.state.srcData && !__paint.state.processing);
  await page.locator('[data-workflow="recolor"]').first().click();
  await page.locator('#recolorAdvanced summary').click();
  const expand = page.locator('#recolorEdgeExpand');
  assert.equal(await expand.inputValue(), '2');
  assert.deepEqual(await expand.locator('option').evaluateAll(els => els.map(el => el.value)), ['0', '1', '2', '3', '4', '5']);
  await page.evaluate(() => __paint.recolor.setTolerance(132));
  const point = await page.evaluate(() => {
    const s = __paint.state, box = document.querySelector('#view').getBoundingClientRect();
    return [box.left + s.panX + 20.5 * s.zoom, box.top + s.panY + 30.5 * s.zoom];
  });
  await page.mouse.click(...point);
  const ready = depth => page.waitForFunction(depth => {
    const r = __paint.recolor.state();
    return r.count && !r.maskPending && r.edgeExpand === depth;
  }, depth);
  const sample = () => page.evaluate(() => {
    const r = __paint.recolor.state(), w = __paint.state.recolor.weights;
    return { count: r.count, row: Array.from({ length: 6 }, (_, i) => w[30 * 112 + 42 + i]) };
  });
  await ready(2);
  const two = await sample();
  if (screenshotPath) await page.screenshot({ path: screenshotPath.replace(/\.png$/, '-2px.png') });
  await expand.selectOption('5');
  await ready(5);
  const five = await sample();
  if (screenshotPath) await page.screenshot({ path: screenshotPath.replace(/\.png$/, '-5px.png') });
  assert.ok(five.count > two.count, 'browser: five-pixel band genuinely wider');
  assert.deepEqual(five.row, [163, 130, 99, 69, 38, 0]);
  assert.deepEqual(two.row, [163, 130, 0, 0, 0, 0]);
  if (saveRoundTrip) {
    const pending = page.waitForEvent('download');
    await page.evaluate(() => __paint.saveProject());
    const saved = JSON.parse(fs.readFileSync(await (await pending).path()));
    assert.equal(saved.settings.recolor.edgeExpand, 5);
    for (const legacy of [false, true]) {
      if (legacy) {
        delete saved.settings.recolor.preciseSelection;
        saved.settings.recolor.edgeExpand = 2;
      }
      await page.evaluate(() => { window.previousImage = __paint.state.srcData; });
      await page.locator('#projectInput').setInputFiles({ name: 'synthetic.gundam-paint.json',
        mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
      await page.waitForFunction(() => __paint.state.srcData !== window.previousImage &&
        !__paint.state.processing && !__paint.state.restoreInProgress);
      assert.equal(await expand.inputValue(), legacy ? '2' : '5');
      assert.equal(await page.locator('#recolorPreciseSelection').isChecked(), !legacy);
    }
  }
  return { two, five };
}

async function browser() {
  const { chromium } = require('playwright');
  const { pathToFileURL } = require('node:url');
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, offline: true, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
    await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href);
    const stats = await checkPage(page, process.env.PAINT_EDGE_SCREENSHOT, true);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log('PASS file:// edge depth, saved 5px, legacy 2px, no external requests:', JSON.stringify(stats));
  } finally { await browser.close(); }
}

if (require.main === module && process.argv.includes('--browser'))
  browser().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { checkPage };
