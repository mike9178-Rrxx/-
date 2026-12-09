'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

const W = 112, H = 68;
const armor = [154, 172, 182]; // #9AACB6, not a photo sample
const polished = [172, 179, 181]; // same pale paint with weaker tint
const groove = [31, 34, 38];
const black = [27, 30, 35];
const foreign = [202, 165, 126];
const armorHex = 0x9aacb6;
const mix = t => armor.map((c, i) => Math.round(black[i] + (c - black[i]) * t));

function frame(colorAt) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 5; y < H - 5; y++) for (let x = 5; x < W - 5; x++) {
    const rgb = colorAt(x, y);
    data.set([...rgb, 255], 4 * (y * W + x));
  }
  return data;
}
// Two dark parts at different contacts with a three-pixel anti-aliased edge.
const seamAt = x => 44 + Math.floor((x - 28) / 5);
const lip = frame((x, y) => {
  const d = y - seamAt(x);
  if (y <= 12) return black;
  if (y <= 15) return mix([.18, .36, .68][y - 13]);
  return d < 0 ? armor : d < 3 ? mix([.68, .36, .18][d]) : black;
});
const cut = (width, face = polished) => frame((x, y) => {
  if (y < 10 || y > 57) return black;
  const offset = x - 46 - Math.floor((y - 30) / 5);
  return offset < 0 ? armor : offset < width ? groove : face;
});
// A broad contact shadow may contain no sharp step. It leads to a dark,
// almost flat material, unlike the separate 3px anti-aliased transition.
const rampBlack = frame(x => x < 31 ? armor : mix(Math.max(0, 1 - (x - 30) / 22)));

const options = { target: armorHex, scope: 'local', seeds: [{ x: 22, y: 30, target: armorHex }],
  coverage: 70, edgeExpand: 5, preciseSelection: true, localBoundaryModel: true,
  allowGradualShading: true, autoEdgeBand: true };
const pick = (engine, src, tolerance, extra = {}) =>
  engine.buildColorRangeMask(src, W, H, { ...options, tolerance, ...extra });
const where = (r, x, y) => r.weights[y * W + x];
function count(r, accept, weights = r.weights) {
  let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (accept(x, y) && weights[y * W + x]) n++;
  return n;
}
function measure(engine, tolerance) {
  const a = pick(engine, lip, tolerance);
  const edgeTop = [15, 14, 13, 12].map(y => where(a, 30, y));
  const edgeBottom = [0, 1, 2, 3].map(d => where(a, 30, seamAt(30) + d));
  const blackLips = count(a, (x, y) => y <= 12 || y >= seamAt(x) + 3);
  const same2 = pick(engine, cut(2, armor), tolerance);
  const b = pick(engine, cut(3), tolerance);
  const white = count(b, (x, y) => x >= 60 && x < 100 && y >= 16 && y < 52);
  const white2 = count(same2, (x, y) => x >= 60 && x < 100 && y >= 16 && y < 52);
  const line = count(b, (x, y) => {
    const d = x - 46 - Math.floor((y - 30) / 5);
    return y >= 10 && y <= 57 && d >= 0 && d < 3;
  });
  const line2 = count(same2, (x, y) => {
    const d = x - 46 - Math.floor((y - 30) / 5);
    return y >= 10 && y <= 57 && d >= 0 && d < 2;
  });
  const foreignCount = count(pick(engine, cut(3, foreign), tolerance), (x, y) => x >= 60);
  const broadSplit = count(pick(engine, cut(5, armor), tolerance), (x, y) => x >= 60);
  const c = pick(engine, rampBlack, tolerance);
  const blackRamp = count(c, x => x >= 52);
  const rampCore = count(c, x => x >= 52, c.coreWeights);
  return { edgeTop, edgeBottom, blackLips, white, white2, line, line2, foreignCount, broadSplit, blackRamp, rampCore };
}
const load = f => { require(resolve(__dirname, '..', f)); return globalThis.ColorRangeRecolor; };
const kernels = ['js/color-range-recolor.js', 'js/desktop/color-range-recolor.js'].map(load);
const results = kernels.map(kernel => [40, 237].map(t => measure(kernel, t)));
console.log(JSON.stringify(results));
for (const readings of results) for (const r of readings) {
  for (const edge of [r.edgeTop, r.edgeBottom]) {
    assert.ok(edge[0] > 0, 'the mixed pixel closer to pale paint is selected');
    assert.deepEqual(edge.slice(1), [0, 0, 0], 'dark-side mixtures and pure outside remain clear');
  }
  assert.equal(r.blackLips, 0);
  assert.equal(r.white, 1440, 'the full opposite pale panel is selected');
  assert.equal(r.white2, 1440, 'exact same pigment beyond 2px engraving is selected');
  assert.equal(r.line, 0);
  assert.equal(r.line2, 0);
  assert.equal(r.foreignCount, 0, 'do not cross to different paint');
  assert.equal(r.broadSplit, 0, 'do not cross a wide black separator even to the same paint');
  assert.equal(r.blackRamp, 0, 'the flood must not reach a dark part through a smooth rim');
}
assert.deepEqual(results[0], results[1], 'same thresholds and behavior in both runtimes');
for (const [low, high] of results) assert.deepEqual(high, low, 'critical regions are stable at tolerance 237');

async function checkRealPage(page) {
  const guide = page.locator('#onboardingDismiss');
  if (await guide.isVisible()) await guide.click();
  const set = value => page.locator('#recolorTolerance').evaluate((el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  const ready = value => page.waitForFunction(value => {
    const r = __paint.recolor.state();
    return r.tolerance === value && r.count && !r.maskPending && r.edgeExpand === 5;
  }, value);
  const all = [];
  for (const [name, data] of [['black-neighbor', lip], ['engraved-white-panel', cut(3)], ['black-contact-ramp', rampBlack]]) {
    const png = await page.evaluate(({ width, height, data }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.putImageData(new ImageData(Uint8ClampedArray.from(data), width, height), 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { width: W, height: H, data: Array.from(data) });
    const filename = 'synthetic-' + name + '.png';
    await page.locator('#fileInput').setInputFiles({ name: filename, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.waitForFunction(name => __paint.state.name === name && __paint.state.srcData && !__paint.state.processing, filename);
    await page.locator('[data-workflow="recolor"]').first().click();
    const advanced = page.locator('#recolorAdvanced');
    if (!await advanced.evaluate(el => el.open)) await advanced.locator('summary').click();
    assert.equal(await page.locator('#recolorPreciseSelection').isChecked(), true);
    await page.locator('#recolorEdgeExpand').selectOption('5');
    await set(40);
    const point = await page.evaluate(() => {
      const s = __paint.state, b = document.querySelector('#view').getBoundingClientRect();
      return [b.left + s.panX + 22.5 * s.zoom, b.top + s.panY + 30.5 * s.zoom];
    });
    await page.mouse.click(...point);
    await ready(40);
    const inspect = () => page.evaluate(({ name, width }) => {
      const w = __paint.state.recolor.weights;
      if (name === 'black-neighbor') return [[15,14,13,12], [44,45,46,47]].map(ys => ys.map(y => w[y * width + 30]));
      if (name === 'engraved-white-panel') {
        let white = 0;
        for (let y = 16; y < 52; y++) for (let x = 60; x < 100; x++) white += Number(!!w[y * width + x]);
        return { white, line: w[30 * width + 47] };
      }
      let black = 0;
      for (let y = 5; y < 63; y++) for (let x = 52; x < 107; x++) black += Number(!!w[y * width + x]);
      return { black };
    }, { name, width: W });
    const low = await inspect();
    await set(237);
    await ready(237);
    const high = await inspect();
    assert.deepEqual(high, low, name + ': same acceptance regions at user settings');
    if (name === 'black-neighbor') assert.deepEqual(high, [[173,0,0,0],[173,0,0,0]]);
    else if (name === 'engraved-white-panel') assert.deepEqual(high, { white: 1440, line: 0 });
    else assert.deepEqual(high, { black: 0 });
    all.push({ name, low, high });
  }
  return all;
}

async function browser() {
  const { chromium } = require('playwright');
  const { pathToFileURL } = require('node:url');
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, offline: true });
    const page = await context.newPage();
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
    await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href);
    const results = await checkRealPage(page);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log('PASS file:// actual slider 40 → 237, offline:', JSON.stringify(results));
  } finally { await browser.close(); }
}
if (require.main === module && process.argv.includes('--browser'))
  browser().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { checkRealPage };
