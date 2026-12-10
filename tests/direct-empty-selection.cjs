'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({channel: process.env.PAINT_TEST_BROWSER || 'msedge', headless: true});
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, offline: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(path.join(__dirname, '../index.html')).href);
    if (await page.locator('#onboardingDismiss').isVisible()) await page.locator('#onboardingDismiss').click();
    const pen = page.locator('#recolorSelectBrush'), eraser = page.locator('#recolorSelectEraser');
    assert.ok(await pen.isDisabled());
    assert.ok(await eraser.isDisabled());
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 360; canvas.height = 260;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#dab32d'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(',')[1];
    });
    await page.locator('#fileInput').setInputFiles({name:'synthetic-yellow.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
    await page.locator('[data-workflow="recolor"]').click();
    assert.ok(await pen.isEnabled(), 'pen can start a selection before a pick');
    assert.ok(await eraser.isEnabled(), 'empty eraser is enabled but harmless');
    await eraser.click();
    assert.equal(await page.evaluate(() => __paint.state.recolor.weights), null);
    await pen.click();
    assert.equal(await page.evaluate(() => __paint.state.recolor.weights), null, 'arm the tool without selecting');
    await page.locator('#recolorRepairEdge').uncheck();
    await page.locator('#recolorRepairDiameter').evaluate(e => {e.value='1';e.dispatchEvent(new Event('input',{bubbles:true}));});
    const point = (x,y) => page.evaluate(({x,y}) => {
      const s = __paint.state, b = document.querySelector('#view').getBoundingClientRect();
      return [b.left+s.panX+(x+.5)*s.zoom,b.top+s.panY+(y+.5)*s.zoom];
    }, {x,y});
    const metric = () => page.evaluate(() => {
      const s=__paint.state,r=s.recolor,p=130*s.W+170;
      return { count:r.count, weights:Array.from(r.weights.slice(p,p+4)), target:r.target, pending:r.maskPending };
    });
    await page.mouse.move(...await point(170,130));
    await page.mouse.down();
    assert.equal((await metric()).count,1);
    await page.mouse.move(...await point(173,130),{steps:3});
    assert.deepEqual(await metric(),{count:4,weights:[255,255,255,255],target:0xdab32d,pending:false});
    await page.mouse.up();
    await eraser.click();
    await page.mouse.click(...await point(173,130));
    assert.deepEqual((await metric()).weights,[255,255,255,0]);
    await page.evaluate(() => __paint.undo());
    assert.deepEqual((await metric()).weights,[255,255,255,255],'undo the eraser while editing the hand-drawn mask');
    await page.evaluate(() => __paint.redo());
    await page.evaluate(() => __paint.recolor.setTolerance(80));
    assert.deepEqual((await metric()).weights,[255,255,255,0],'changing a threshold cannot replace hand-painted weights');
    await pen.click();
    await page.mouse.move(...await point(170,131));
    await page.mouse.down();
    await page.mouse.move(...await point(172,131),{steps:2});
    await page.mouse.up();
    assert.equal((await metric()).count,6);
    const encoded = kind => page.evaluate(kind => ProjectPersistence.encodeBytes(__paint.state[kind].data),kind);
    const maskBytes = () => page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolor.weights));
    const manualMask = await maskBytes();
    await page.evaluate(mode => {__paint.recolor.setTransferMode(mode); __paint.setColor('#101354');}, process.env.PAINT_TEST_TRANSFER || 'color-filter');
    await page.evaluate(() => __paint.recolor.preview());
    await page.waitForFunction(() => __paint.state.recolor.previewCount === 6);
    const pixels = kind => page.evaluate(kind => {
      const s=__paint.state,d=s[kind].data,k=4*(130*s.W+170);
      return Array.from(d.subarray(k,k+16));
    },kind);
    const preview = await pixels('recolorPreviewImage');
    const manualPreview = await encoded('recolorPreviewImage');
    const original = await pixels('recolorImage');
    assert.notDeepEqual(preview.slice(0,12),original.slice(0,12));
    assert.deepEqual(preview.slice(12),original.slice(12),'unselected tail untouched');
    await page.evaluate(() => __paint.recolor.apply());
    assert.deepEqual(await pixels('recolorImage'),preview,'committed layer matches preview');
    await page.evaluate(() => __paint.undo());
    assert.deepEqual(await pixels('recolorImage'),original,'existing undo works');
    await page.evaluate(async () => {
      await __paint.recolor.setScope('region');
      __paint.selectRect(170,130,172,131,true);
      await __paint.recolor.sample(171,130);
    });
    await page.waitForFunction(() => __paint.state.recolor.count === 6 && !__paint.state.recolor.maskPending);
    assert.equal(await maskBytes(),manualMask,'direct and region pick create the same masks');
    await page.evaluate(() => __paint.recolor.preview());
    await page.waitForFunction(() => __paint.state.recolor.previewCount === 6);
    assert.equal(await encoded('recolorPreviewImage'),manualPreview,'the matching automatic selection renders the same pixels');
    await page.evaluate(() => __paint.recolor.apply());
    assert.equal(await encoded('recolorImage'),manualPreview,'the matching automatic selection commits the same pixels');
    assert.deepEqual(errors, []);
    console.log('Direct empty selection PASS: first stroke 1 → 4 px, erase to 3; 6-pixel brush and click masks, preview and apply match; undo restored.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
