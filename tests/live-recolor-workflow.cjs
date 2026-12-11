'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { makeRecolorFixture } = require('./recolor-fixture.cjs');

const root = path.resolve(process.env.PAINT_WORKFLOW_ROOT || path.join(__dirname, '..'));
const baseline = process.argv.includes('--baseline');
const bench = process.argv.includes('--bench');
const scale = bench ? 3 : 1;

async function open(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, offline: true });
  const errors = [];
  const remote = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) remote.push(req.url()); });
  await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
  const welcome = page.locator('#onboardingDismiss');
  if (await welcome.isVisible()) await welcome.click();
  const file = await makeRecolorFixture(page);
  if (scale > 1) {
    const png = await page.evaluate(async ({png, scale}) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const c = document.createElement('canvas');
      c.width = image.width * scale;
      c.height = image.height * scale;
      c.getContext('2d').drawImage(image, 0, 0, c.width, c.height);
      return c.toDataURL('image/png').split(',')[1];
    }, { png: file.buffer.toString('base64'), scale });
    file.buffer = Buffer.from(png, 'base64');
  }
  await page.locator('#fileInput').setInputFiles(file);
  await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
  await page.locator('[data-workflow="recolor"]').click();
  return { page, errors, remote };
}

function raw(page, field) {
  return page.evaluate(field => {
    const image = __paint.state[field];
    return image ? ProjectPersistence.encodeBytes(image.data) : null;
  }, field);
}

function point(page, x, y) {
  return page.evaluate(({ x, y, scale }) => {
    const s = __paint.state, b = document.querySelector('#view').getBoundingClientRect();
    return [b.left+s.panX+(x*scale+.5)*s.zoom, b.top+s.panY+(y*scale+.5)*s.zoom];
  }, { x, y, scale });
}

function waitMask(page) {
  return page.waitForFunction(() => {
    const r = __paint.state.recolor;
    return r.count > 0 && !r.maskPending;
  }, undefined, { timeout: 12000 });
}

function frame(page) {
  return page.evaluate(() => __paint.state.recolor.timings.previewRequest || 0);
}

async function waitFrame(page, after, message, timeout = 12000) {
  try {
    await page.waitForFunction(after => {
      const s = __paint.state, r = s.recolor;
      return !r.maskPending && r.previewOn && r.previewCount > 0 &&
        s.recolorPreviewImage && r.timings.previewRequest > after;
    }, after, { timeout });
  } catch (error) {
    throw new Error(message, { cause: error });
  }
}

function inputRange(page, id, value) {
  return page.locator('#' + id).evaluate((el, value) => {
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

function chooseLibrary(page, code) {
  return page.locator('#paintLibraryList button[data-paint-code="' + code + '"]').click();
}

async function applyPaint(page) {
  const previous = await page.evaluate(() => __paint.state.history.length);
  await page.locator('#recolorApplyBtnBar').click();
  await page.waitForFunction(previous => __paint.state.history.length === previous + 1 && !__paint.state.recolor.previewOn, previous);
}

async function steadyTimings(page) {
  return page.evaluate(() => {
    const s = __paint.state, r = s.recolor;
    return { width: s.W, height: s.H, count: r.count, backend: r.backend,
      maskMs: r.timings.readyMs, previewMs: r.timings.transferMs, previewCpuMs: r.timings.transferCpuMs };
  });
}

async function dragRange(page, id, values) {
  const before = await frame(page), started = performance.now();
  await page.evaluate(async ({ id, values }) => {
    const el = document.getElementById(id);
    const samples = window.__workflowFrameGaps = [];
    const inputStart = performance.now();
    let previous = 0;
    const tick = at => {
      if (previous) samples.push(at - previous);
      previous = at;
      if (at - inputStart < 550) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    for (const value of values) {
      el.value = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 34));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { id, values });
  await waitFrame(page, before, 'dragging ' + id + ' renders the final trial');
  const doneMs = performance.now() - started;
  await page.waitForFunction(() => window.__workflowFrameGaps.length > 3);
  const gaps = await page.evaluate(() => window.__workflowFrameGaps.slice().sort((a,b) => a-b));
  return {wallMs:doneMs,p95FrameGapMs:gaps[Math.min(gaps.length-1,Math.floor(gaps.length*.95))],maxFrameGapMs:gaps.at(-1)};
}

async function workflow(browser) {
  const { page, errors, remote } = await open(browser);
  try {
    const png0 = !bench && await raw(page, 'recolorImage');
    const oldFrame = await frame(page);
    const start = performance.now();
    await page.mouse.click(...await point(page, 250, 130));
    await waitMask(page);
    if (baseline) {
      assert.equal(await frame(page), oldFrame, 'baseline requires an explicit preview');
      await page.locator('#recolorPreviewBtnBar').click();
    }
    await waitFrame(page, oldFrame, 'picking a part should paint the preview without an extra click', 6000);
    if (!bench) assert.equal(await raw(page, 'recolorImage'), png0, 'new preview has not applied a coat');
    const firstPick = { ...await steadyTimings(page), wallMs: performance.now() - start };
    if (!baseline) {
      assert.ok(await page.locator('#recolorTolerance').isVisible(), 'simple threshold is visible without opening Advanced');
      assert.equal(await page.locator('#recolorAdvanced').evaluate(e => e.open), false);
      assert.equal(await page.locator('#paintLibraryPanel').evaluate(e => e.open), false);
      assert.equal(await page.locator('#recolorTransferMode option').count(), 2);
    }

    const traced = [];
    let last = await frame(page);
    if (baseline) await page.locator('#recolorAdvanced > summary').click();
    await page.locator('#recolorTransferMode').selectOption('color-filter');
    await waitFrame(page, last, 'switching mode refreshes the selected part');
    assert.ok(await page.locator('#recolorFilterExposure').isVisible(), 'filter lightness is available by the mode');
    const toleranceBefore = await frame(page);
    await inputRange(page, 'recolorTolerance', 67);
    if (baseline) {
      await waitMask(page);
      if (await frame(page) === toleranceBefore) await page.locator('#recolorPreviewBtnBar').click();
    }
    await waitFrame(page, toleranceBefore, 'slider rebuild should render a new preview');
    traced.push({ event: 'tolerance', ...await steadyTimings(page) });
    if (bench) {
      const timing = await dragRange(page, 'recolorTolerance', [45,49,53,57,61,65,69,67]);
      traced.push({event:'threshold drag (8 inputs)', ...timing, ...await steadyTimings(page)});
    }

    await page.locator('#paintLibraryPanel > summary').click();
    const libraryBefore = await frame(page);
    await chooseLibrary(page, 'H58');
    await waitFrame(page, libraryBefore, 'library paint should update without a preview command');
    await page.locator('#paintLibraryPanel > summary').click();
    const chosen = await page.evaluate(() => [__paint.state.color, __paint.state.paintLibraryCode]);
    assert.deepEqual(chosen, ['#a8a221','H58']);
    if (!baseline) assert.ok(await page.locator('#paintLibraryRecents [data-paint-code="H58"]').isVisible(),
      'recent paint is available with the library closed');

    const exposureBefore = await frame(page);
    const started = performance.now();
    await page.evaluate(async () => {
      const el = document.querySelector('#recolorFilterExposure');
      const gaps = window.__workflowFrameGaps = [];
      if (PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')) {
        const long = window.__workflowLongFrames = [];
        const watch = new PerformanceObserver(list => {
          for (const frame of list.getEntries()) long.push({ms: Math.round(frame.duration),
            scripts: frame.scripts.map(s => [s.sourceFunctionName || s.invoker, Math.round(s.duration)]).filter(row => row[1] > 6)});
        });
        watch.observe({type:'long-animation-frame'});
        setTimeout(() => watch.disconnect(), 1000);
      }
      let before = 0, stop = false;
      const tick = now => { if (before) gaps.push(now - before); before = now; if (!stop) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      for (const value of [-5,-10,-15,-20,-25,-30,-35,-40]) {
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 34));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      setTimeout(() => { stop = true; }, 600);
    });
    await waitFrame(page, exposureBefore, 'moving filter lightness refreshes preview');
    // Compare the final visible pixels to one terminal render, not just to a changing request counter.
    const afterBurst = await frame(page);
    await page.waitForTimeout(260);
    const exposed = !bench && await raw(page, 'recolorPreviewImage');
    const steady = await steadyTimings(page);
    const gaps = await page.evaluate(() => window.__workflowFrameGaps.slice().sort((a,b) => a-b));
    const p95FrameGapMs = gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * .95))];
    traced.push({ event:'filter drag (8 inputs)', wallMs: performance.now()-started,
      afterBurst, p95FrameGapMs, maxFrameGapMs:gaps.at(-1), ...steady,
      ...(bench ? {longFrames:await page.evaluate(() => window.__workflowLongFrames || [])} : {}) });
    if (!bench) {
      await page.locator('#recolorPreviewBtnBar').click();
      await waitFrame(page, afterBurst, 'explicit preview remains usable');
      assert.equal(await raw(page, 'recolorPreviewImage'), exposed, 'the live preview must settle at the final slider value');
    }

    const ready = await page.evaluate(() => ({
      hex:__paint.state.color, paint:__paint.state.paintLibraryCode, tolerance:__paint.state.recolor.tolerance,
      mode:__paint.state.recolor.transferMode, exposure:__paint.state.recolor.filterExposure,
    }));
    await applyPaint(page);
    if (!bench) {
      assert.equal(await raw(page, 'recolorImage'), exposed, 'apply commits the current visible preview');
      assert.equal(await page.evaluate(() => __paint.state.recolor.count), 0, 'previous mask clears without selecting a neighbor for the user');
      const undone = await raw(page, 'recolorImage');
      await page.locator('#view').focus();
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => __paint.state.history.length === 0);
      assert.equal(await raw(page, 'recolorImage'), png0);
      await page.evaluate(() => __paint.redo());
      assert.equal(await raw(page, 'recolorImage'), undone);
    }
    const next = await frame(page);
    await page.mouse.click(...await point(page, 250, 366));
    await waitMask(page);
    if (baseline) await page.locator('#recolorPreviewBtnBar').click();
    await waitFrame(page, next, 'can click the next part without reselecting a tool');
    assert.deepEqual(await page.evaluate(() => ({
      hex:__paint.state.color, paint:__paint.state.paintLibraryCode,tolerance:__paint.state.recolor.tolerance,
      mode:__paint.state.recolor.transferMode,exposure:__paint.state.recolor.filterExposure,
    })), ready, 'color, threshold, mode and filter exposure stay the same for the next part');

    if (!baseline && !bench) {
      const pen = page.locator('#recolorSelectBrush');
      const eraser = page.locator('#recolorSelectEraser');
      await page.locator('#paintLibraryRecents [data-paint-code="H58"]').click();
      await pen.click();
      await page.locator('#recolorRepairEdge').uncheck();
      await inputRange(page, 'recolorRepairDiameter', 2);
      const countBeforeBrush = await page.evaluate(() => __paint.state.recolor.count);
      const before = await frame(page);
      await page.mouse.move(...await point(page, 250, 325));
      await page.mouse.down();
      await waitFrame(page, before, 'a held brush stroke updates before release');
      const liveStroke = await frame(page);
      await page.mouse.move(...await point(page, 260, 325), { steps: 5 });
      await page.mouse.up();
      await waitFrame(page, liveStroke, 'repair stroke updates live preview');
      const countAfterBrush = await page.evaluate(() => __paint.state.recolor.count);
      assert.ok(countAfterBrush > countBeforeBrush);
      const beforeErase = await frame(page);
      await eraser.click();
      await page.mouse.click(...await point(page, 250, 325));
      await waitFrame(page, beforeErase, 'erasing updates live preview');
      assert.ok(await page.evaluate(() => __paint.state.recolor.count) < countAfterBrush);
      await page.locator('#view').focus();
      const beforeUndo = await frame(page);
      await page.keyboard.press('Control+z');
      await waitFrame(page, beforeUndo, 'undoing one stroke updates live preview');
      assert.equal(await page.evaluate(() => __paint.state.recolor.count), countAfterBrush);
      await eraser.click();
      await applyPaint(page);
      assert.equal(await eraser.getAttribute('aria-pressed'), 'true', 'erase remains the current tool after apply');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(remote, []);
    console.log(JSON.stringify({ route:'offline file://', baseline, firstPick, traced }));
  } finally {
    await page.close();
  }
}

async function countWorkflow(browser) {
  const { page, errors, remote } = await open(browser);
  try {
    const advanced = page.locator('#recolorAdvanced > summary');
    const library = page.locator('#paintLibraryPanel > summary');
    // Simulate a returning project with two paints already used. In the old
    // flow the panels stay open after setup, so openings are not charged per part.
    if (baseline) await advanced.click();
    await page.locator('#recolorTransferMode').selectOption('color-filter');
    await library.click();
    await chooseLibrary(page, 'C2');
    await chooseLibrary(page, 'H58');
    if (!baseline) await library.click();
    const measurements = [];
    for (const [x, y, code, tolerance] of [[250,130,'C2',68],[250,366,'H58',49]]) {
      const actions = [];
      const act = async (label, run) => { await run(); actions.push(label); };
      const start = performance.now(), before = await frame(page);
      await act('点零件', async () => page.mouse.click(...await point(page, x, y)));
      await waitMask(page);
      await act('调容差', () => inputRange(page, 'recolorTolerance', tolerance));
      await waitMask(page);
      await act('选漆', baseline ? () => chooseLibrary(page, code) :
        () => page.locator('#paintLibraryRecents [data-paint-code="' + code + '"]').click());
      if (baseline) await act('点预览', () => page.locator('#recolorPreviewBtnBar').click());
      await waitFrame(page, before, 'the measured trial must produce a paint frame');
      await act('应用', () => applyPaint(page));
      measurements.push({ actions, count: actions.length, scriptedMs: performance.now()-start });
    }
    assert.deepEqual(measurements.map(x => x.count), baseline ? [5,5] : [4,4]);
    assert.deepEqual(errors, []);
    assert.deepEqual(remote, []);
    const hash = require('node:crypto').createHash('sha256').update(await raw(page,'recolorImage')).digest('hex');
    console.log(JSON.stringify({ sample:'warm palette, two synthetic parts; one slider operation counts as one', baseline, measurements, hash }));
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.PAINT_TEST_BROWSER || 'msedge', headless: true });
  try { await (process.argv.includes('--count') ? countWorkflow(browser) : workflow(browser)); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
