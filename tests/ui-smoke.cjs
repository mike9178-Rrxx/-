const { chromium } = require('playwright');
const { makeRecolorFixture, name: recolorFixtureName } = require('./recolor-fixture.cjs');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
  await page.setInputFiles('#fileInput', await makeRecolorFixture(page));
  await page.waitForFunction(fixtureName => __paint.state.name === fixtureName && __paint.state.labels && !__paint.state.processing, recolorFixtureName);
  const probe = await page.evaluate(() => {
    const s = __paint.state, d = s.srcData.data;
    for (let y = 60; y < s.H - 60; y += 3) for (let x = 60; x < s.W - 60; x += 3) {
      const k = (y * s.W + x) * 4, r = d[k], g = d[k + 1], b = d[k + 2];
      if (b > 150 && b - r > 80 && b - g > 50 && r < 90 && g < 120) return { x, y };
    }
  });
  const pt = await page.evaluate(({ x, y }) => {
    const s = __paint.state, r = document.querySelector('#view').getBoundingClientRect();
    return { x: r.left + s.panX + x * s.zoom, y: r.top + s.panY + y * s.zoom };
  }, probe);

  // 左侧工具栏：选择性改色 in rail
  assert.ok(await page.locator('.rail [data-tool="recolor"]').count() === 1);
  await page.locator('.rail [data-tool="recolor"]').click();
  assert.equal(await page.evaluate(() => __paint.state.tool), 'recolor');
  assert.equal(await page.locator('#recolorBar').isVisible(), true);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction(() => __paint.recolor.state().count > 0);
  const marked = await page.evaluate(() => __paint.recolor.state());
  assert.ok(marked.outlineSegments > 0, '取色后必须出现颜色范围线框');
  assert.equal(marked.previewCount, 0, '取色后不能自动改色');
  assert.equal(marked.previewOn, false);
  assert.equal(marked.coverage, 70);
  const covBase = marked.count;
  await page.locator('#recolorCoverage').evaluate(el => {
    el.value = '100';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => !__paint.recolor.state().maskPending);
  assert.ok(await page.evaluate(() => __paint.recolor.state().count) >= covBase, '覆盖力度应能增加颜色范围');
  await page.locator('#recolorCoverage').evaluate(el => {
    el.value = '70';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => !__paint.recolor.state().maskPending);

  const old = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  await page.locator('.swatch[data-color="#c8102e"]').click();
  assert.equal((await page.evaluate(() => __paint.recolor.state())).previewCount, 0, '只选颜色不改色');
  assert.deepEqual(await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe), old);

  await page.locator('#recolorPreviewBtnBar').click();
  await page.waitForFunction(() => __paint.recolor.state().previewCount > 0);
  assert.deepEqual(await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe), old, '预览不写入底图');
  assert.ok(await page.locator('#recolorApplyBtnBar').isEnabled());
  await page.locator('#recolorApplyBtnBar').click();
  await page.waitForTimeout(150);
  const now = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.ok(now.r > old.r + 20 && now.b < old.b - 20);
  assert.match(await page.locator('#recolorStatus').textContent(), /已应用/);
  assert.equal(await page.evaluate(() => __paint.recolor.state().count), 0);
  assert.ok(await page.locator('#recolorResetBtn').isEnabled());
  await page.locator('#railUndo').click();
  const undo = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.deepEqual(undo, old);

  // 左侧工具栏：先框矩形区域，再取色 -> Restrict To Region
  await page.locator('#recolorModeRect').click();
  assert.equal(await page.evaluate(() => __paint.state.recolor.mode), 'rect');
  await page.mouse.move(pt.x - 55, pt.y - 55);
  await page.mouse.down();
  await page.mouse.move(pt.x + 55, pt.y + 55, { steps: 5 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => !!__paint.state.selMask), '矩形区域应写入选区');
  assert.equal(await page.evaluate(() => __paint.state.recolor.restrict), true, '框选区域后自动限定改色范围');
  assert.equal(await page.evaluate(() => __paint.state.recolor.mode), 'pick');
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction(() => __paint.recolor.state().count > 0);
  const restricted = await page.evaluate(() => {
    const s = __paint.state, w = s.recolor.weights, m = s.selMask;
    let outside = 0;
    for (let p = 0; p < w.length; p++) if (w[p] && !m[p]) outside++;
    return { count: s.recolor.count, outside, outline: s.recolorOutline ? s.recolorOutline.length / 4 : 0 };
  });
  assert.equal(restricted.outside, 0);
  assert.ok(restricted.count > 0);
  assert.ok(restricted.outline > 0);
  assert.match(await page.locator('#recolorStatus').textContent(), /限当前选区/);
  await page.locator('#recolorApplyBtn').click();
  await page.waitForTimeout(150);
  const inside = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.ok(inside.r > old.r + 20);
  const dlPromise = page.waitForEvent('download');
  await page.evaluate(() => __paint.exportPNG());
  const dl = await dlPromise;
  const b64 = require('node:fs').readFileSync(await dl.path()).toString('base64');
  const exported = await page.evaluate(async ({ b64, x, y }) => {
    const im = new Image();
    im.src = 'data:image/png;base64,' + b64;
    await im.decode();
    const c = document.createElement('canvas');
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    return Array.from(g.getImageData(x, y, 1, 1).data);
  }, { b64, x: probe.x, y: probe.y });
  assert.ok(exported[0] > exported[2], '导出的 PNG 必须包含 Selective Recolor 结果');
  await page.locator('#recolorResetBtn').click();
  const reset = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.deepEqual(reset, old);
  await page.locator('#recolorRegionClear').click();
  assert.equal(await page.evaluate(() => __paint.state.recolor.restrict), false);

  // 工程保存、损坏工程保护、打开往返和自动恢复
  await page.evaluate(() => __paint.sample(false));
  await page.waitForFunction(() => __paint.state.labels && !__paint.state.processing && __paint.state.renderMode === 'flat');
  await page.evaluate(() => {
    const s = __paint.state;
    const p = s.labels.findIndex((v, i) => v > 0 && !s.mask[i] && !(s.bgMask && s.bgMask[i]));
    __paint.setColor('#123a6b');
    __paint.fillAt(p % s.W, Math.floor(p / s.W));
  });
  const savedBefore = await page.evaluate(() => ({
    pixel: __paint.recolorPixel(260, 260),
    stats: __paint.stats(),
    dirty: __paint.state.projectDirty,
    W: __paint.state.W,
    H: __paint.state.H
  }));
  assert.equal(savedBefore.dirty, true, '编辑后工程必须标记为未保存');
  const savePromise = page.waitForEvent('download');
  await page.evaluate(() => __paint.saveProject());
  const projectDownload = await savePromise;
  const projectPath = await projectDownload.path();
  assert.ok(projectDownload.suggestedFilename().endsWith('.gundam-paint.json'));
  const projectJson = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  assert.equal(projectJson.format, 'gundam-paint-project');
  assert.equal(projectJson.source.width, savedBefore.W);
  assert.equal(projectJson.source.height, savedBefore.H);

  const badPath = path.join(os.tmpdir(), 'gundam-paint-lab-corrupt.json');
  fs.writeFileSync(badPath, '{"format":"gundam-paint-project","version":999}', 'utf8');
  const beforeCorrupt = await page.evaluate(() => __paint.originalPixel(260, 260));
  await page.setInputFiles('#projectInput', badPath);
  await page.waitForTimeout(120);
  assert.deepEqual(await page.evaluate(() => __paint.originalPixel(260, 260)), beforeCorrupt, '损坏工程不得覆盖当前图片');
  const badLayerPath = path.join(os.tmpdir(), 'gundam-paint-lab-corrupt-layer.json');
  const badLayerProject = Object.assign({}, projectJson, { layers: Object.assign({}, projectJson.layers, { recolorDataURL: 'data:image/png;base64,AA==' }) });
  fs.writeFileSync(badLayerPath, JSON.stringify(badLayerProject), 'utf8');
  await page.setInputFiles('#projectInput', badLayerPath);
  await page.waitForTimeout(120);
  assert.deepEqual(await page.evaluate(() => __paint.originalPixel(260, 260)), beforeCorrupt, '损坏改色层不得覆盖当前图片');
  const badHistoryPath = path.join(os.tmpdir(), 'gundam-paint-lab-corrupt-history.json');
  const badHistoryProject = Object.assign({}, projectJson, { history: [{ type: 'recolor', idx: projectJson.history[0] && projectJson.history[0].idx }] });
  fs.writeFileSync(badHistoryPath, JSON.stringify(badHistoryProject), 'utf8');
  await page.setInputFiles('#projectInput', badHistoryPath);
  await page.waitForTimeout(120);
  assert.deepEqual(await page.evaluate(() => __paint.originalPixel(260, 260)), beforeCorrupt, '损坏历史不得覆盖当前图片');

  await page.setInputFiles('#projectInput', projectPath);
  await page.waitForFunction(() => __paint.state.W > 0 && !__paint.state.processing && !__paint.state.restoreInProgress && __paint.state.projectDirty === false);
  const restored = await page.evaluate(() => ({
    pixel: __paint.recolorPixel(260, 260),
    stats: __paint.stats(),
    selection: !!__paint.state.selMask,
    savedAt: __paint.state.projectSavedAt
  }));
  assert.equal(restored.stats.W, savedBefore.W);
  assert.equal(restored.stats.H, savedBefore.H);
  assert.equal(restored.stats.painted, savedBefore.stats.painted);
  assert.ok(restored.savedAt);

  // 自动恢复只在空白启动页提示，恢复后保留已保存的编辑结果
  await page.evaluate(() => {
    const s = __paint.state;
    const p = s.labels.findIndex((v, i) => v > 0 && !s.mask[i] && !(s.bgMask && s.bgMask[i]));
    __paint.setColor('#c8102e');
    __paint.fillAt(p % s.W, Math.floor(p / s.W));
  });
  await page.waitForTimeout(1450);
  await page.reload();
  await page.waitForSelector('#recoveryNotice:not([hidden])', { timeout: 5000 });
  await page.locator('#restoreProjectBtn').click();
  await page.waitForFunction(() => __paint.state.img && __paint.state.W > 0 && !__paint.state.processing && !__paint.state.restoreInProgress && __paint.state.projectDirty === false && __paint.stats().painted > 0);
  assert.ok(await page.evaluate(() => __paint.stats().painted > 0));
  await page.evaluate(() => __paint.clearAutosave());
  const memory = await page.evaluate(() => ({ bytes: __paint.estimateRuntimeBytes(), budget: __paint.state.memoryBudgetBytes }));
  assert.ok(memory.bytes <= memory.budget, '运行时内存估算必须在预算内');
  assert.deepEqual(errors, []);
  console.log('UI smoke: rail tool, outline-before-color, explicit preview, apply, undo, region-first restriction, export, reset, clear region PASS');
  const noIdb = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const noIdbErrors = [];
  noIdb.on('pageerror', e => noIdbErrors.push(e.message));
  await noIdb.addInitScript(() => {
    try { Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }); } catch (error) { /* ignore */ }
  });
  await noIdb.goto(pathToFileURL(path.join(root, 'index.html')).href);
  await noIdb.evaluate(() => __paint.sample(false));
  await noIdb.waitForFunction(() => __paint.state.labels && !__paint.state.processing);
  assert.equal(await noIdb.evaluate(() => __paint.state.W > 0), true);
  await noIdb.evaluate(() => {
    const s = __paint.state;
    const p = s.labels.findIndex((v, i) => v > 0 && !s.mask[i]);
    if (p >= 0) { __paint.setColor('#123a6b'); __paint.fillAt(p % s.W, Math.floor(p / s.W)); }
  });
  await noIdb.waitForTimeout(1300);
  assert.ok(await noIdb.evaluate(() => (localStorage.getItem('gundam-paint-lab:latest') || '').length > 0));
  await noIdb.reload();
  await noIdb.waitForSelector('#recoveryNotice:not([hidden])', { timeout: 5000 });
  await noIdb.locator('#restoreProjectBtn').click();
  await noIdb.waitForFunction(() => __paint.state.img && !__paint.state.processing && !__paint.state.restoreInProgress);
  assert.deepEqual(noIdbErrors, []);
  await noIdb.close();
  await browser.close();
})();
