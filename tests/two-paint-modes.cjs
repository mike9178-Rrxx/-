'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { makeRecolorFixture } = require('./recolor-fixture.cjs');

const hash = encoded => createHash('sha256').update(encoded).digest('hex');
const here = resolve(__dirname, '..');
const baseline = process.env.PAINT_MODE_BASELINE;
const modes = [['paint', 0], ['color-filter', 0], ['color-filter', -40], ['color-filter', 40], ['color-filter', -60], ['color-filter', 60]];
const legacy = [['flat-paint', 'paint'], ['luminance', 'color-filter'], ['paint', 'paint']];

async function fresh(browser, root, readErrors, run) {
  const context = await browser.newContext({ viewport: { width: 1350, height: 900 }, acceptDownloads: true });
  try {
    const page = await context.newPage();
    page.on('pageerror', err => readErrors.push(err.message));
    await page.goto(pathToFileURL(resolve(root, 'index.html')).href);
    if (await page.locator('#onboardingDismiss').isVisible()) await page.locator('#onboardingDismiss').click();
    return await run(page);
  } finally {
    await context.close();
  }
}

async function paint(page, mode, exposure, snapshot = false) {
  await page.locator('#fileInput').setInputFiles(await makeRecolorFixture(page));
  await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
  await page.evaluate(async ({ mode, exposure }) => {
    const app = __paint;
    app.setTool('recolor');
    await app.recolor.setScope('global');
    await app.recolor.setTolerance(110);
    app.recolor.setTransferMode(mode);
    if (mode === 'color-filter') {
      const input = document.querySelector('#recolorFilterExposure');
      input.value = exposure;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    app.setColor('#7A443C');
    app.recolor.sample(250, 130);
  }, { mode, exposure });
  await page.waitForFunction(() => __paint.recolor.state().count > 10000 && !__paint.recolor.state().maskPending);
  await page.evaluate(() => __paint.recolor.preview());
  await page.waitForFunction(() => __paint.state.recolorPreviewImage && __paint.state.recolor.previewCount > 0);
  const frame = await page.evaluate(() => {
    const s = __paint.state, encode = ProjectPersistence.encodeBytes;
    return { mask: encode(s.recolor.weights), preview: encode(s.recolorPreviewImage.data),
      source: encode(s.recolorImage.data) };
  });
  await page.evaluate(() => __paint.recolor.apply());
  const applied = await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data));
  assert.equal(applied, frame.preview, 'apply matches preview');
  assert.notEqual(applied, frame.source, 'selection has changed color');
  const pixels = { mask: hash(frame.mask), preview: hash(frame.preview), source: hash(frame.source), applied: hash(applied) };
  if (!snapshot) return { pixels };
  await page.evaluate(() => __paint.capturePaletteVariant('synthetic scheme'));
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#saveProjectBtn').click()]);
  const project = JSON.parse(await require('node:fs/promises').readFile(await download.path(), 'utf8'));
  return { pixels, project };
}

async function verifyImport(browser, errors, scenario, expected, sample) {
  const project = structuredClone(sample.project);
  project.settings.recolor.transferMode = scenario;
  project.settings.recolor.flatShade = 32;
  if (scenario !== 'luminance') project.settings.recolor.flatPaint = true;
  assert.ok(project.layers.recolorDataURL && project.history?.length, 'fixture includes applied pixels and undo history');
  await fresh(browser, here, errors, async page => {
    await page.locator('#projectInput').setInputFiles({ name: 'synthetic-legacy.gundam-paint.json',
      mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
    await page.waitForFunction(() => __paint.state.recolorImage && __paint.state.projectSavedAt && !__paint.state.processing);
    const actual = await page.evaluate(() => ({
      mode: __paint.state.recolor.transferMode,
      bytes: ProjectPersistence.encodeBytes(__paint.state.recolorImage.data),
      names: __paint.state.variants.map(v => v.name)
    }));
    assert.equal(actual.mode, expected, scenario + ' migrates on import');
    assert.equal(hash(actual.bytes), sample.pixels.applied, 'saved recolored pixels are not recalculated');
    assert.deepEqual(actual.names, ['synthetic scheme']);
    await page.evaluate(() => __paint.undo());
    assert.equal(hash(await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data))), sample.pixels.source);
    await page.evaluate(() => __paint.redo());
    assert.equal(hash(await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data))), sample.pixels.applied);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#saveProjectBtn').click()]);
    const saved = JSON.parse(await require('node:fs/promises').readFile(await download.path(), 'utf8'));
    assert.equal(saved.settings.recolor.transferMode, expected);
    assert.equal(Object.hasOwn(saved.settings.recolor, 'flatShade'), false);
    assert.equal(Object.hasOwn(saved.settings.recolor, 'flatPaint'), false);
    assert.equal(saved.layers.recolorDataURL, project.layers.recolorDataURL);
  });
  console.log('Migration %s -> %s: applied bytes, undo/redo, scheme and saved project verified.', scenario, expected);
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.PAINT_TEST_BROWSER || 'msedge', headless: true });
  const errors = [];
  try {
    let sharedFixture;
    for (const [scenario, expected] of legacy) {
      const sample = baseline ? await fresh(browser, baseline, errors, page => paint(page, scenario === 'paint' ? 'flat-paint' : scenario, 0, true)) :
        (sharedFixture ||= await fresh(browser, here, errors, page => paint(page, 'paint', 0, true)));
      await verifyImport(browser, errors, scenario, expected, sample);
    }
    await fresh(browser, here, errors, async page => {
      const options = await page.locator('#recolorTransferMode option').evaluateAll(nodes => nodes.map(n => [n.value, n.textContent]));
      assert.deepEqual(options, [['paint', '换漆 · 按色卡明暗'], ['color-filter', '滤镜改色']]);
      assert.equal(await page.locator('#recolorFlatField, #recolorFlatShade').count(), 0);
    });
    const renders = [];
    for (const [mode, exposure] of modes) {
      const { pixels } = await fresh(browser, here, errors, page => paint(page, mode, exposure));
      if (baseline) {
        const prior = (await fresh(browser, baseline, errors, page => paint(page, mode, exposure))).pixels;
        assert.equal(pixels.mask, prior.mask, mode + '/' + exposure + ' keeps the same selection');
        assert.equal(pixels.source, prior.source, 'same input photo');
        if (mode === 'paint') assert.deepEqual(pixels, prior, 'photo-paint rendering stays byte exact');
        if (mode === 'color-filter' && !exposure) assert.notEqual(pixels.applied,prior.applied,'the new zero takes the swatch lightness');
      }
      renders.push(pixels.applied);
    }
    assert.equal(new Set(renders).size, modes.length, 'both modes work and filter exposure changes the pixels');
    assert.deepEqual(errors, []);
    console.log('File browser: exactly two modes, distinct filter exposure renders' + (baseline ? ', same baseline mask and byte-exact paint.' : '.'));
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
