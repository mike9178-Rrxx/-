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
const exposures = [0, -40, 40, -60, 60];
const legacy = ['flat-paint', 'luminance', 'paint'];

async function fresh(browser, root, readErrors, run) {
  const context = await browser.newContext({ viewport: { width: 1350, height: 900 }, acceptDownloads: true, offline: true });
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
    if (typeof app.recolor.setTransferMode === 'function') app.recolor.setTransferMode(mode);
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
  await page.evaluate(() => __paint.recolor.sample(250, 130));
  await page.waitForFunction(() => __paint.recolor.state().count > 10000 && !__paint.recolor.state().maskPending);
  const pendingMask = await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolor.weights));
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#saveProjectBtn').click()]);
  const project = JSON.parse(await require('node:fs/promises').readFile(await download.path(), 'utf8'));
  return { pixels, project, pendingMask };
}

async function verifyImport(browser, errors, scenario, sample) {
  const expected = 'color-filter';
  const project = structuredClone(sample.project);
  project.settings.recolor.transferMode = scenario;
  project.settings.recolor.flatShade = 32;
  Object.assign(project.settings.recolor, { filterExposure: -23, hueTolerance: 107, satTolerance: 83, lightTolerance: 129 });
  if (scenario !== 'luminance') project.settings.recolor.flatPaint = true;
  assert.ok(project.selection.pendingPhoto?.maps?.weights && project.selection.pendingPhoto.seeds.length);
  assert.ok(project.layers.recolorDataURL && project.history?.length, 'fixture includes applied pixels and undo history');
  await fresh(browser, here, errors, async page => {
    await page.locator('#projectInput').setInputFiles({ name: 'synthetic-legacy.gundam-paint.json',
      mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
    await page.waitForFunction(() => __paint.state.recolorImage && __paint.state.projectSavedAt && !__paint.state.processing);
    const actual = await page.evaluate(() => ({
      mode: __paint.state.recolor.transferMode,
      bytes: ProjectPersistence.encodeBytes(__paint.state.recolorImage.data),
      exposure: __paint.state.recolor.filterExposure,
      pendingWeights: ProjectPersistence.encodeBytes(__paint.state.recolor.weights),
      names: __paint.state.variants.map(v => v.name)
    }));
    assert.equal(actual.mode, expected, scenario + ' migrates on import');
    assert.equal(Number(actual.exposure), -23, 'saved exposure is retained');
    assert.equal(hash(actual.bytes), sample.pixels.applied, 'saved recolored pixels are not recalculated');
    assert.deepEqual(actual.names, ['synthetic scheme']);
    assert.equal(actual.pendingWeights, sample.pendingMask, 'pending selection weights are not recalculated');
    const [roundTrip] = await Promise.all([page.waitForEvent('download'), page.locator('#saveProjectBtn').click()]);
    const pending = JSON.parse(await require('node:fs/promises').readFile(await roundTrip.path(), 'utf8')).selection.pendingPhoto;
    assert.deepEqual(pending.maps.weights, project.selection.pendingPhoto.maps.weights);
    assert.deepEqual(pending.seeds, project.selection.pendingPhoto.seeds);
    await page.evaluate(() => __paint.undo());
    assert.equal(hash(await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data))), sample.pixels.source);
    await page.evaluate(() => __paint.redo());
    assert.equal(hash(await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data))), sample.pixels.applied);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#saveProjectBtn').click()]);
    const saved = JSON.parse(await require('node:fs/promises').readFile(await download.path(), 'utf8'));
    assert.equal(saved.settings.recolor.transferMode, expected);
    assert.equal(saved.settings.recolor.filterExposure, -23);
    for (const key of ['tolerance', 'hueTolerance', 'satTolerance', 'lightTolerance']) {
      assert.equal(saved.settings.recolor[key], project.settings.recolor[key], key + ' survives migration');
    }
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
    const sample = baseline ? await fresh(browser, baseline, errors, page => paint(page, 'paint', 0, true)) :
      await fresh(browser, here, errors, page => paint(page, 'color-filter', 0, true));
    for (const scenario of legacy) await verifyImport(browser, errors, scenario, sample);
    await fresh(browser, here, errors, async page => {
      await page.locator('#fileInput').setInputFiles(await makeRecolorFixture(page));
      await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
      await page.evaluate(() => __paint.setTool('recolor'));
      assert.equal(await page.locator('#recolorTransferMode, #recolorFlatField, #recolorFlatShade').count(), 0);
      const exposure = page.locator('#recolorFilterExposure');
      assert.equal(await page.locator('#recolorAdvanced').evaluate(n => n.open), false, 'advanced settings remain collapsed');
      assert.equal(await exposure.isVisible(), true, 'filter lightness is visible in the recolor settings');
      assert.deepEqual(await exposure.evaluate(n => [n.min, n.max, n.value]), ['-60', '60', '0']);
    });
    const renders = [];
    for (const exposure of exposures) {
      const { pixels } = await fresh(browser, here, errors, page => paint(page, 'color-filter', exposure));
      if (baseline) {
        const prior = (await fresh(browser, baseline, errors, page => paint(page, 'color-filter', exposure))).pixels;
        assert.deepEqual(pixels, prior, 'filter pixels and selection unchanged at exposure ' + exposure);
      }
      renders.push(pixels.applied);
    }
    assert.equal(new Set(renders).size, exposures.length, 'filter exposure changes pixels');
    assert.deepEqual(errors, []);
    console.log('Offline file browser: one mode, working exposure' + (baseline ? ', same baseline selection and byte-exact filter.' : '.'));
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
