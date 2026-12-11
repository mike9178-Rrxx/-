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
  assert.ok(await page.locator('#emptyOpen[data-start-workflow="recolor"]').isVisible());
  assert.ok(await page.locator('[data-workflow="lineart"]').isHidden());
  await page.setViewportSize({ width: 900, height: 700 });
  await page.locator('#workflowMoreToggle').click();
  const narrowWorkflow = await page.evaluate(() => {
    const card = document.querySelector('[data-workflow="lineart"]').getBoundingClientRect();
    const save = document.querySelector('#saveProjectBtn').getBoundingClientRect();
    return { cardRight: card.right, viewport: window.innerWidth, saveRight: save.right };
  });
  assert.ok(narrowWorkflow.cardRight <= narrowWorkflow.viewport + 1);
  assert.ok(narrowWorkflow.saveRight <= narrowWorkflow.viewport + 1);
  const [lineartChooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator('#workflowMore [data-workflow="lineart"]').click()
  ]);
  await lineartChooser.setFiles(await makeRecolorFixture(page));
  await page.waitForFunction(fixtureName => __paint.state.name === fixtureName && __paint.state.labels && !__paint.state.processing, recolorFixtureName);
  assert.equal(await page.evaluate(() => __paint.state.workflow), 'lineart', '彩色图片也保留明确选择的线稿工作流');
  await page.setViewportSize({ width: 1600, height: 1000 });
  const advanced = page.locator('details.advanced:has(#thickness)');
  const sensitivityBefore = await page.locator('#sensitivity').inputValue();
  await advanced.locator('summary').click();
  assert.equal(await advanced.getAttribute('open'), '');
  await advanced.locator('summary').click();
  assert.equal(await page.locator('#sensitivity').inputValue(), sensitivityBefore);
  await page.locator('[data-workflow="recolor"]').click();
  assert.deepEqual(await page.evaluate(() => ({ workflow: __paint.state.workflow, tool: __paint.state.tool })), { workflow: 'recolor', tool: 'recolor' });
  await page.locator('[data-workflow="render3d"]').click();
  await page.waitForFunction(() => !__paint.state.processing);
  assert.equal(await page.evaluate(() => __paint.state.workflow), 'render3d');
  const probe = await page.evaluate(() => {
    const s = __paint.state, d = s.srcData.data;
    for (let y = 60; y < s.H - 60; y += 3) for (let x = 60; x < s.W - 60; x += 3) {
      const k = (y * s.W + x) * 4, r = d[k], g = d[k + 1], b = d[k + 2];
      if (b > 150 && b - r > 80 && b - g > 50 && r < 90 && g < 120) return { x, y };
    }
  });
  // 左侧工具栏：选择性改色 in rail
  assert.ok(await page.locator('.rail [data-tool="recolor"]').count() === 1);
  await page.locator('.rail [data-tool="recolor"]').click();
  assert.equal(await page.evaluate(() => __paint.state.tool), 'recolor');
  assert.equal(await page.locator('#recolorBar').isVisible(), true);
  await page.waitForFunction(() => document.querySelector('#view').clientHeight === Math.floor(document.querySelector('#stage').getBoundingClientRect().height));
  const pt = await page.evaluate(({ x, y }) => {
    const s = __paint.state, r = document.querySelector('#view').getBoundingClientRect();
    return { x: r.left + s.panX + x * s.zoom, y: r.top + s.panY + y * s.zoom };
  }, probe);
  // 探针只在蓝块左缘内 2px。工具栏显隐、预览/抓方案、撤销等操作都会
  // 改变栏高，舞台经 ResizeObserver 重算 fitView()，旧 pt 的缩放/平移
  // 随即过时，点下去会落到灰色背景上（122 行就是这样超时的）。
  // 所以首次取色之后，每次点击/拖动前都要用当前 zoom/pan 重新换算。
  const currentPt = async () => {
    await page.waitForFunction(() => document.querySelector('#view').clientHeight === Math.floor(document.querySelector('#stage').getBoundingClientRect().height));
    return page.evaluate(({ x, y }) => {
      const s = __paint.state, r = document.querySelector('#view').getBoundingClientRect();
      return { x: r.left + s.panX + x * s.zoom, y: r.top + s.panY + y * s.zoom };
    }, probe);
  };
  // 与 122 行诊断相同的输出：超时时先打印取色状态再原样抛出。
  // maskPending=true/count=0 是计算卡住；maskPending=false/count=0
  // 是点击没启动计算或计算被取消后返回空；seedRgb 约 226,226,226
  // 说明点偏到了灰底，seed 在蓝块内仍被保护则是背景模型误判。
  const logRecolorDiagnostic = async (label, points) => {
    console.log(`DIAGNOSTIC ui-smoke:${label} recolor-state`, JSON.stringify(await page.evaluate(() => {
      const s = __paint.recolor.state();
      const seed = s.seeds[s.seeds.length - 1];
      let seedRgb = null;
      if (seed) {
        const st = __paint.state, d = st.srcData.data;
        const k = (Math.round(seed.y) * st.W + Math.round(seed.x)) * 4;
        seedRgb = { r: d[k], g: d[k + 1], b: d[k + 2] };
      }
      return { count: s.count, maskPending: s.maskPending, previewOn: s.previewOn, picking: s.picking, seeds: s.seeds, seedRgb, zoom: __paint.state.zoom, panX: __paint.state.panX, panY: __paint.state.panY, frozen: s.frozen, tool: __paint.state.tool, workflow: __paint.state.workflow, status: s.status };
    })));
    if (points) console.log(`DIAGNOSTIC ui-smoke:${label} click-points`, JSON.stringify(points));
  };
  const waitRecolorCount = async (label, points) => {
    try {
      await page.waitForFunction(() => __paint.recolor.state().count > 0 && !__paint.recolor.state().maskPending);
    } catch (error) {
      await logRecolorDiagnostic(label, points);
      throw error;
    }
  };
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction(() => __paint.recolor.state().count > 0 && !__paint.recolor.state().maskPending);
  await page.waitForFunction(() => __paint.recolor.state().previewCount > 0);
  const marked = await page.evaluate(() => __paint.recolor.state());
  assert.equal(marked.overlayVisible, false, '实时试色默认不盖选区高亮');
  assert.ok(marked.previewOn && marked.previewCount > 0, '取色即试色');
  assert.ok(await page.evaluate(() => __paint.state.recolorImage.data.every((v,i) => v === __paint.state.srcData.data[i])), '自动试色不改已应用画面');
  assert.equal(marked.coverage, 70);
  const markedCount = marked.count;
  const repairBefore = await page.evaluate(() => ({ pixels: Array.from(__paint.state.recolorImage.data), history: __paint.state.history.length }));
  await page.locator('#recolorAdvanced summary').click();
  await page.locator('#recolorExcludeBtn').click();
  assert.equal(await page.locator('#recolorExcludeBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => __paint.recolor.state().count), markedCount, '排除按钮先等待画布取点');
  const seedPoint = await page.evaluate(() => {
    const s = __paint.state, seed = s.recolor.seeds[0], rect = document.querySelector('#view').getBoundingClientRect();
    return [rect.left + s.panX + (seed.x + .5) * s.zoom, rect.top + s.panY + (seed.y + .5) * s.zoom];
  });
  await page.mouse.click(...seedPoint);
  assert.equal(await page.evaluate(() => __paint.recolor.state().count), markedCount, '确认前保留选区');
  await page.locator('#recolorSubtractConfirm').click();
  await page.waitForFunction(() => !__paint.recolor.state().maskPending);
  assert.ok(await page.evaluate(() => __paint.recolor.state().count) < markedCount, '排除当前区域只能修改临时颜色范围');
  assert.deepEqual(await page.evaluate(() => ({ pixels: Array.from(__paint.state.recolorImage.data), history: __paint.state.history.length })), repairBefore, '排除不得改正式层或历史');
  await page.locator('#recolorResampleBtn').click();
  assert.equal(await page.evaluate(() => __paint.recolor.state().picking), true);
  const resamplePt = await currentPt();
  await page.mouse.click(resamplePt.x, resamplePt.y);
  await waitRecolorCount('resample', { probe, pt: resamplePt });
  const liveDiagnostics = await page.evaluate(() => __paint.getCurrentDiagnostics());
  assert.equal(liveDiagnostics.selection.count, markedCount);
  assert.equal(liveDiagnostics.segmentation.nonEmptyRegions, await page.evaluate(() => new Set(Array.from(__paint.state.labels).filter(id => id > 0)).size));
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
  const priorPaintFrame = await page.evaluate(() => __paint.state.recolor.timings.previewRequest || 0);
  await page.locator('.swatch[data-color="#c8102e"]').click();
  await page.waitForFunction(prior => {
    const r = __paint.state.recolor;
    return r.previewCount > 0 && r.timings.previewRequest > prior;
  }, priorPaintFrame);
  assert.deepEqual(await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe), old, '预览不写入底图');
  await page.evaluate(() => __paint.capturePaletteVariant('预览期间捕获'));
  assert.deepEqual(await page.evaluate(async ({ x, y }) => {
    const s = __paint.state, variant = s.variants[0];
    const image = await ProjectPersistence.dataURLToImage(variant.recolorData);
    const canvas = document.createElement('canvas'); canvas.width = s.W; canvas.height = s.H;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    const d = ctx.getImageData(x, y, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: d[3] };
  }, probe), old, '方案必须捕获正式改色层');
  // 第二次取色前重新换算屏幕点：预览与抓方案会触发 updateRecolorBar，
  // 工具栏按钮显隐可能改变栏高，舞台随之被 ResizeObserver 重算 fitView，
  // 旧 pt 的缩放/平移已过时，会点到别的像素上（探针只在蓝块左缘内 2px）。
  const pt2 = await currentPt();
  await page.mouse.click(pt2.x, pt2.y);
  try {
    await page.waitForFunction(() => __paint.recolor.state().count > 0 && !__paint.recolor.state().maskPending);
  } catch (error) {
    // Diagnostic only: log the recolor state at timeout, then rethrow so the
    // test still fails the same way. maskPending=true/count=0 means the
    // calculation is stuck; maskPending=false/count=0 means the click never
    // started a calculation (or it was cancelled and returned count 0).
    // seeds now carries x/y and seedRgb carries the sampled pixel, so a
    // stale screen point (seed on gray background) can be told apart from
    // a background-model misclassification (seed on blue, still protected).
    console.log('DIAGNOSTIC ui-smoke:122 recolor-state-after-second-click', JSON.stringify(await page.evaluate(() => {
      const s = __paint.recolor.state();
      const seed = s.seeds[s.seeds.length - 1];
      let seedRgb = null;
      if (seed) {
        const st = __paint.state, d = st.srcData.data;
        const k = (Math.round(seed.y) * st.W + Math.round(seed.x)) * 4;
        seedRgb = { r: d[k], g: d[k + 1], b: d[k + 2] };
      }
      return { count: s.count, maskPending: s.maskPending, previewOn: s.previewOn, picking: s.picking, seeds: s.seeds, seedRgb, zoom: __paint.state.zoom, panX: __paint.state.panX, panY: __paint.state.panY, frozen: s.frozen, tool: __paint.state.tool, workflow: __paint.state.workflow, status: s.status };
    })));
    console.log('DIAGNOSTIC ui-smoke:122 click-points', JSON.stringify({ probe, pt, pt2 }));
    throw error;
  }
  await page.locator('#recolorPreviewBtnBar').click();
  await page.waitForFunction(() => __paint.recolor.state().previewCount > 0);
  assert.ok(await page.locator('#recolorApplyBtnBar').isEnabled());
  await page.locator('#recolorApplyBtnBar').click();
  await page.waitForTimeout(150);
  const now = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.ok(now.r > old.r + 20 && now.b < old.b - 20);
  assert.match(await page.locator('#recolorStatus').textContent(), /已应用/);
  assert.equal(await page.evaluate(() => __paint.recolor.state().count), 0);
  assert.equal(await page.evaluate(() => __paint.getCurrentDiagnostics().selection), null);
  assert.match(await page.locator('#recolorDiagnostics').textContent(), /范围为空/);
  assert.ok(await page.locator('#recolorResetBtn').isEnabled());
  await page.locator('#railUndo').click();
  const undo = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.deepEqual(undo, old);

  // 左侧工具栏：先框矩形区域，再取色 -> Restrict To Region
  await page.locator('#recolorModeRect').click();
  assert.equal(await page.evaluate(() => __paint.state.recolor.mode), 'rect');
  const rectPt = await currentPt();
  await page.mouse.move(rectPt.x - 55, rectPt.y - 55);
  await page.mouse.down();
  await page.mouse.move(rectPt.x + 55, rectPt.y + 55, { steps: 5 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => !!__paint.state.selMask), '矩形区域应写入选区');
  assert.equal(await page.evaluate(() => __paint.state.recolor.restrict), true, '框选区域后自动限定改色范围');
  assert.equal(await page.evaluate(() => __paint.state.recolor.mode), 'pick');
  const selection = () => page.evaluate(() => {
    const s = __paint.state;
    return { kind: s.selKind, points: s.selPoints, restricted: s.recolor.restrict };
  });
  const emptySelection = { kind: '', points: [], restricted: false };
  const rectangle = await selection();
  await page.keyboard.press('Control+z');
  assert.deepEqual(await selection(), emptySelection, 'Ctrl+Z 应撤销刚建立的矩形区域');
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await selection(), rectangle, '重做应恢复原矩形和改色限制');

  await page.locator('#recolorModeLasso').click();
  const lassoPt = await currentPt();
  await page.mouse.move(lassoPt.x - 45, lassoPt.y - 45);
  await page.mouse.down();
  await page.mouse.move(lassoPt.x + 45, lassoPt.y - 40, { steps: 4 });
  await page.mouse.move(lassoPt.x + 12, lassoPt.y + 52, { steps: 4 });
  await page.mouse.move(lassoPt.x - 45, lassoPt.y - 45, { steps: 4 });
  await page.mouse.up();
  const lasso = await selection();
  assert.equal(lasso.kind, 'lasso');
  assert.equal(lasso.restricted, true);
  await page.locator('#railUndo').click();
  assert.deepEqual(await selection(), rectangle, '撤销套索应恢复上一矩形');
  await page.locator('#recolorModePick').focus();
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await selection(), lasso, '改色按钮有焦点时也可重做套索');

  const afterLassoPt = await currentPt();
  await page.mouse.click(afterLassoPt.x, afterLassoPt.y);
  await waitRecolorCount('208-after-lasso', { probe, pt: afterLassoPt });
  await page.locator('#recolorPreviewBtnBar').click();
  await page.waitForFunction(() => __paint.recolor.state().previewCount > 0);
  await page.locator('#recolorRegionClear').click();
  assert.deepEqual(await selection(), emptySelection);
  assert.deepEqual(await page.evaluate(() => {
    const s = __paint.state;
    return { pending: s.recolor.maskPending, seeds: s.recolor.seeds.length, overlay: !!s.recolorRangeOverlay, preview: s.recolor.previewOn };
  }), { pending: false, seeds: 0, overlay: false, preview: false }, '清除应同时取消范围计算和预览');
  assert.deepEqual(await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe), old);
  await page.locator('#railUndo').click();
  assert.deepEqual(await selection(), lasso, '撤销清除应恢复原套索');
  await page.evaluate(async ({ x, y }) => {
    const building = __paint.recolor.sample(x, y);
    document.querySelector('#recolorRegionClear').click();
    await building;
  }, probe);
  assert.deepEqual(await selection(), emptySelection, '计算中清除应让旧范围失效');
  assert.equal(await page.evaluate(() => __paint.recolor.state().count), 0);
  await page.locator('#railUndo').click();
  const afterClearPt = await currentPt();
  await page.mouse.click(afterClearPt.x, afterClearPt.y);
  await waitRecolorCount('after-clear-during-calculation', { probe, pt: afterClearPt });
  await page.locator('#recolorPreviewBtnBar').focus();
  await page.keyboard.press('Escape');
  assert.deepEqual(await selection(), emptySelection, 'Esc 应一次清掉已完成的套索和取色范围');
  await page.keyboard.press('Control+z');
  assert.deepEqual(await selection(), lasso);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await selection(), rectangle);

  const restrictedPt = await currentPt();
  await page.mouse.click(restrictedPt.x, restrictedPt.y);
  await waitRecolorCount('restricted', { probe, pt: restrictedPt });
  await page.waitForFunction(() => __paint.recolor.state().previewCount > 0);
  const restricted = await page.evaluate(() => {
    const s = __paint.state, w = s.recolor.weights, m = s.selMask;
    let outside = 0;
    for (let p = 0; p < w.length; p++) if (w[p] && !m[p]) outside++;
    return { count: s.recolor.count, outside, restrict: s.recolor.restrict };
  });
  assert.equal(restricted.outside, 0);
  assert.ok(restricted.count > 0);
  assert.ok(restricted.restrict);
  await page.locator('#recolorShowMask').click();
  assert.ok(await page.evaluate(() => __paint.recolor.state().overlayVisible));
  await page.locator('#recolorApplyBtnBar').click();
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
  await page.locator('[data-workflow="recolor"]').click();
  await page.evaluate(() => __paint.capturePaletteVariant('已应用改色'));
  const appliedId = await page.evaluate(() => __paint.state.currentVariantId);
  await page.locator('#recolorResetBtn').click();
  await page.evaluate(id => __paint.applyPaletteVariant(id), appliedId);
  assert.deepEqual(await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe), inside);
  assert.equal(await page.evaluate(() => __paint.state.tool), 'recolor');
  assert.ok(await page.locator('#recolorResetBtn').isEnabled(), '恢复正式改色后可继续重置');
  await page.locator('#recolorResetBtn').click();
  const reset = await page.evaluate(({ x, y }) => __paint.recolorPixel(x, y), probe);
  assert.deepEqual(reset, old);
  await page.locator('#recolorRegionClear').click();
  assert.equal(await page.evaluate(() => __paint.state.recolor.restrict), false);
  await page.evaluate(async () => {
    const project = JSON.stringify(__paint.collectProjectSnapshot());
    await __paint.openProjectFile(new File([project], 'selection-history.gundam-paint.json'));
  });
  await page.waitForFunction(() => !__paint.state.processing && !__paint.state.restoreInProgress);
  assert.deepEqual(await selection(), emptySelection);
  await page.locator('#railUndo').click();
  assert.deepEqual(await selection(), rectangle, '工程重开后可撤销清除区域');
  await page.locator('#railRedo').click();
  assert.deepEqual(await selection(), emptySelection, '工程重开后仍可重做清除');

  // 工程保存、损坏工程保护、打开往返和自动恢复
  await page.evaluate(() => __paint.sample(false));
  await page.waitForFunction(() => __paint.state.labels && !__paint.state.processing && __paint.state.renderMode === 'flat');
  const workflowLayerBefore = await page.evaluate(() => __paint.stats().painted);
  await page.locator('[data-workflow="recolor"]').click();
  assert.equal(await page.evaluate(() => __paint.state.workflow), 'recolor');
  assert.equal(await page.evaluate(() => __paint.stats().painted), workflowLayerBefore);
  await page.locator('#workflowMoreToggle').click();
  await page.locator('[data-workflow="lineart"]').click();
  await page.waitForFunction(() => !__paint.state.processing && __paint.state.workflow === 'lineart');
  const variantPoint = await page.evaluate(() => {
    const s = __paint.state;
    // The sample line drawing has a frame-connected paper region even when bgMask is absent.
    const p = s.labels.findIndex((v, i) => v > 0 && v !== s.labels[0] && !s.mask[i] && !s.bgMask?.[i] &&
      [1, -1, s.W, -s.W].every(offset => s.labels[i + offset] === v));
    return { p, x: p % s.W, y: Math.floor(p / s.W) };
  });
  assert.ok(variantPoint.p >= 0, 'use an enclosed paint region for the palette and overlap checks');
  await page.evaluate(async ({ x, y }) => {
    const s = __paint.state;
    s.selMask = new Uint8Array(s.W * s.H);
    await __paint.recolor.sample(x, y);
    __paint.setTool('select');
  }, variantPoint);
  assert.ok(await page.evaluate(() => __paint.getCurrentDiagnostics().selection.selectionOverlap) > 0);
  await page.locator('#selClear').click();
  assert.equal(await page.evaluate(() => __paint.getCurrentDiagnostics().selection.selectionOverlap), 0, '清除选区后范围诊断同步更新');
  await page.evaluate(() => { __paint.recolor.cancel(); __paint.setWorkflow('lineart'); });
  await page.waitForFunction(() => !__paint.state.processing);
  await page.evaluate(({ x, y }) => { __paint.setColor('#123a6b'); __paint.fillAt(x, y); }, variantPoint);
  await page.locator('#chkLines').locator('..').click();
  await page.locator('#variantName').fill('蓝白方案');
  await page.locator('#variantCaptureBtn').click();
  const variantBlue = await page.evaluate(({ p }) => __paint.state.colors[p], variantPoint);
  const blueDownload = page.waitForEvent('download');
  await page.evaluate(() => __paint.exportPNG());
  const bluePng = fs.readFileSync(await (await blueDownload).path());
  const blueRegions = await page.evaluate(() => __paint.state.regionCount);
  await page.locator('[data-workflow="render3d"]').click();
  await page.waitForFunction(() => !__paint.state.processing);
  await page.evaluate(() => __paint.applyPaletteVariant(__paint.state.variants[0].id));
  await page.waitForFunction(() => !__paint.state.processing);
  assert.equal(await page.evaluate(() => __paint.state.regionCount), blueRegions, '跨工作流切回方案须恢复有效分区');
  await page.locator('#chkLines').locator('..').click();
  await page.evaluate(({ x, y }) => { __paint.setColor('#c8102e'); __paint.fillAt(x, y); }, variantPoint);
  await page.locator('#variantName').fill('红色方案');
  await page.locator('#variantCaptureBtn').click();
  assert.equal(await page.locator('.variant-item').count(), 2);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.variant-item').first().locator('.variant-select').click();
  await page.waitForFunction(({ p, blue }) => __paint.state.currentVariantId === __paint.state.variants[0].id && __paint.state.colors[p] === blue, { p: variantPoint.p, blue: variantBlue });
  assert.equal(await page.locator('.variant-item.active').count(), 1);
  assert.equal(await page.locator('#chkLines').isChecked(), false, '切换方案必须恢复导出线条设置');
  assert.equal(await page.evaluate(() => __paint.state.history.length), 0, '切换建立撤销边界');
  assert.equal(await page.locator('#railUndo').isEnabled(), false, '撤销按钮同步清空后的历史');
  const switchedDownload = page.waitForEvent('download');
  await page.evaluate(() => __paint.exportPNG());
  assert.deepEqual(fs.readFileSync(await (await switchedDownload).path()), bluePng, '方案切回后完整 PNG 像素与渲染参数恢复');
  const race = await page.evaluate(async ({ p }) => {
    const s = __paint.state, [blue, red] = s.variants;
    const decode = ProjectPersistence.dataURLToImage;
    const pending = [];
    ProjectPersistence.dataURLToImage = url => new Promise((resolve, reject) => {
      pending.push(() => decode(url).then(resolve, reject));
    });
    try {
      const first = __paint.applyPaletteVariant(blue.id);
      const second = __paint.applyPaletteVariant(red.id);
      await pending[1](); await second;
      await pending[0](); await first;
      return { current: s.currentVariantId, expected: red.id, pixel: s.colors[p], red: ProjectPersistence.decodeBytes(red.colors.data, Uint32Array)[p] };
    } finally { ProjectPersistence.dataURLToImage = decode; }
  }, variantPoint);
  assert.equal(race.current, race.expected, '后完成的旧切换不能覆盖最新选择');
  assert.equal(race.pixel, race.red);
  await page.evaluate(() => {
    const decode = ProjectPersistence.dataURLToImage;
    __paint.setColor('#1b8f53');
    ProjectPersistence.dataURLToImage = url => new Promise((resolve, reject) => {
      window.releaseVariantDecode = () => decode(url).then(resolve, reject);
    });
    window.pendingVariantSwitch = __paint.applyPaletteVariant(__paint.state.variants[0].id);
    window.restoreVariantDecoder = () => { ProjectPersistence.dataURLToImage = decode; };
    __paint.setTool('fill');
  });
  const dragPoint = await page.evaluate(({ x, y }) => {
    const s = __paint.state, rect = document.querySelector('#view').getBoundingClientRect();
    return { x: rect.left + s.panX + x * s.zoom, y: rect.top + s.panY + y * s.zoom };
  }, variantPoint);
  await page.mouse.move(dragPoint.x, dragPoint.y);
  await page.mouse.down();
  const draggingColor = await page.evaluate(({ p }) => __paint.state.colors[p], variantPoint);
  assert.equal(draggingColor, 0xff1b8f53, '鼠标按下已写入新的分组填色');
  await page.evaluate(async () => {
    try { await window.releaseVariantDecode(); await window.pendingVariantSwitch; }
    finally { window.restoreVariantDecoder(); }
  });
  const afterDecodeColor = await page.evaluate(({ p }) => __paint.state.colors[p], variantPoint);
  await page.mouse.up();
  assert.equal(afterDecodeColor, draggingColor, '未松鼠标的新填色也会使旧方案切换失效');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.variant-item').first().locator('.variant-select').click();
  await page.waitForFunction(({ p, blue }) => __paint.state.currentVariantId === __paint.state.variants[0].id && __paint.state.colors[p] === blue, { p: variantPoint.p, blue: variantBlue });
  await page.locator('.variant-item').last().locator('.variant-action').last().click();
  assert.equal(await page.locator('.variant-item').count(), 1);
  page.once('dialog', dialog => dialog.accept('蓝白终稿'));
  await page.locator('.variant-item .variant-action').first().click();
  assert.equal(await page.locator('.variant-select').textContent(), '蓝白终稿');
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
  assert.ok(projectJson.id);
  assert.equal(projectJson.variants.length, 1);
  assert.equal(projectJson.variants[0].name, '蓝白终稿');
  assert.equal(projectJson.variants[0].sourceProjectId, projectJson.id);
  assert.equal(projectJson.currentVariantId, projectJson.variants[0].id);
  for (const variants of [
    [projectJson.variants[0], projectJson.variants[0]],
    [Object.assign({}, projectJson.variants[0], { recolorData: 'data:image/png;base64,AA==' })]
  ]) {
    await page.evaluate(async project => {
      await __paint.openProjectFile(new File([JSON.stringify(project)], 'invalid-variant.json'));
    }, Object.assign({}, projectJson, { variants }));
    assert.equal(await page.evaluate(() => __paint.state.projectId), projectJson.id, '损坏方案不得覆盖当前工程');
    assert.equal(await page.locator('.variant-select').textContent(), '蓝白终稿');
  }
  await page.evaluate(async project => {
    const damaged = JSON.parse(JSON.stringify(project));
    damaged.id = 'damaged-colors';
    damaged.layers.colors.data = damaged.layers.colors.data.replace(/[A-Za-z0-9+/]/, '!');
    await __paint.openProjectFile(new File([JSON.stringify(damaged)], 'damaged-colors.json'));
  }, projectJson);
  await page.waitForFunction(() => !__paint.state.processing);
  assert.equal(await page.evaluate(() => __paint.state.projectId), projectJson.id, '等长破坏图层编码也须在替换当前工程前拒绝');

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
  assert.equal(await page.evaluate(() => __paint.state.projectId), projectJson.id);
  assert.equal(await page.locator('.variant-select').textContent(), '蓝白终稿');
  assert.equal(await page.evaluate(() => __paint.state.currentVariantId), projectJson.currentVariantId);

  // 自动恢复只在空白启动页提示，恢复后保留已保存的编辑结果
  await page.evaluate(() => {
    const s = __paint.state;
    const p = s.labels.findIndex((v, i) => v > 0 && !s.mask[i] && !(s.bgMask && s.bgMask[i]));
    __paint.setColor('#c8102e');
    __paint.fillAt(p % s.W, Math.floor(p / s.W));
  });
  await page.waitForFunction(async id => {
    const draft = await __paint.readAutosaveDraft();
    return draft && draft.id === id && draft.variants && draft.variants.length === 1 &&
      draft.layers.colors.data === ProjectPersistence.encodeBytes(__paint.state.colors);
  }, projectJson.id);
  await page.reload();
  await page.waitForSelector('#recoveryNotice:not([hidden])', { timeout: 5000 });
  await page.locator('#restoreProjectBtn').click();
  await page.waitForFunction(() => __paint.state.img && __paint.state.W > 0 && !__paint.state.processing && !__paint.state.restoreInProgress && __paint.state.projectDirty === false && __paint.stats().painted > 0);
  assert.ok(await page.evaluate(() => __paint.stats().painted > 0));
  assert.equal(await page.locator('.variant-select').textContent(), '蓝白终稿', '刷新自动恢复保留方案');
  assert.equal(await page.evaluate(() => __paint.state.projectId), projectJson.id);
  const staleImageSwitch = await page.evaluate(async () => {
    const decode = ProjectPersistence.dataURLToImage;
    let release;
    ProjectPersistence.dataURLToImage = url => new Promise((resolve, reject) => {
      release = () => decode(url).then(resolve, reject);
    });
    try {
      const switching = __paint.applyPaletteVariant(__paint.state.variants[0].id);
      __paint.sample(true);
      const newSource = __paint.state.srcData;
      await release(); await switching;
      return { sameSource: __paint.state.srcData === newSource, current: __paint.state.currentVariantId, variants: __paint.state.variants.length, painted: __paint.stats().painted };
    } finally { ProjectPersistence.dataURLToImage = decode; }
  });
  assert.deepEqual(staleImageSwitch, { sameSource: true, current: '', variants: 0, painted: 0 }, '换图使待完成方案切换失效');
  await page.waitForFunction(() => !__paint.state.processing);
  await page.evaluate(() => __paint.clearAutosave());
  const memory = await page.evaluate(() => ({ bytes: __paint.estimateRuntimeBytes(), budget: __paint.state.memoryBudgetBytes }));
  assert.ok(memory.bytes <= memory.budget, '运行时内存估算必须在预算内');
  assert.deepEqual(errors, []);
  console.log('UI smoke: rectangle/lasso clear and undo/redo, diagnostics and repair, preview/apply/reset, palette PNG and history, cross-workflow switch, async switch/edit/image races, project round-trip and autosave PASS');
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
  await noIdb.waitForFunction(() => (localStorage.getItem('gundam-paint-lab:latest') || '').length > 0, null, { timeout: 8000 });
  await noIdb.reload();
  await noIdb.waitForSelector('#recoveryNotice:not([hidden])', { timeout: 5000 });
  await noIdb.locator('#restoreProjectBtn').click();
  await noIdb.waitForFunction(() => __paint.state.img && !__paint.state.processing && !__paint.state.restoreInProgress);
  assert.deepEqual(noIdbErrors, []);
  console.log('UI smoke: IndexedDB unavailable, localStorage recovery PASS');
  await noIdb.close();
  await browser.close();
})();
