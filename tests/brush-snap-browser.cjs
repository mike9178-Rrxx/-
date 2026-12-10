'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: process.env.PAINT_TEST_BROWSER || 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, offline: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
    if (await page.locator('#onboardingDismiss').isVisible()) await page.locator('#onboardingDismiss').click();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 360; canvas.height = 270;
      const c = canvas.getContext('2d');
      c.fillStyle = '#dfb11b'; c.fillRect(0,0,360,150);
      c.fillStyle = '#a5b793'; c.fillRect(0,150,360,120);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.locator('#fileInput').setInputFiles({ name:'synthetic-contour.png', mimeType:'image/png', buffer: Buffer.from(png,'base64') });
    await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
    await page.locator('[data-workflow="recolor"]').click();
    await page.locator('#recolorSelectBrush').click();
    const snap = page.locator('#recolorRepairEdge');
    assert.equal(await snap.isChecked(), true, 'edge snap starts on');
    await page.locator('#recolorRepairDiameter').evaluate(el => { el.value='18'; el.dispatchEvent(new Event('input',{bubbles:true})); });
    const screen = (x,y) => page.evaluate(({x,y}) => {
      const s=__paint.state, r=document.querySelector('#view').getBoundingClientRect();
      return [r.x+s.panX+(x+.5)*s.zoom,r.y+s.panY+(y+.5)*s.zoom];
    }, {x,y});
    await page.mouse.move(...await screen(90,144));
    await page.mouse.down();
    for(const [x,y] of [[112,144],[131,145],[150,144],[169,145],[187,144]]) {
      await page.mouse.move(...await screen(x,y), {steps:1});
      await page.waitForFunction(() => __paint.state.drag?.edgeMark && Math.abs(__paint.state.drag.edgeMark.y - 150) < 1);
    }
    await page.waitForFunction(() => {
      const cursor=document.querySelector('#brushCursorLayer');
      const pixels=cursor.getContext('2d').getImageData(0,0,cursor.width,cursor.height).data;
      for(let k=0;k<pixels.length;k+=4) if(pixels[k]===101 && pixels[k+1]===245 && pixels[k+2]===234 && pixels[k+3]>200) return true;
      return false;
    });
    await page.mouse.up();
    const weights = await page.evaluate(() => {
      const { W, recolor } = __paint.state;
      let edge=0, spill=0, middle=0;
      for(let x=102;x<=176;x++){
        if(recolor.weights[149*W+x]>=200) edge++;
        if(recolor.weights[151*W+x]) spill++;
        if(recolor.weights[143*W+x]) middle++;
      }
      return {edge,spill,middle};
    });
    assert.deepEqual(weights,{edge:75,spill:0,middle:75},'live brush stays on armor despite small direction changes');

    await snap.uncheck();
    const saved = await page.evaluate(() => __paint.collectProjectSnapshot());
    assert.equal(saved.settings.recolor.snapToEdge, false);
    for(const legacy of [false,true]){
      const fixture=structuredClone(saved);
      if(legacy) delete fixture.settings.recolor.snapToEdge;
      fixture.name = legacy ? 'old-no-snap-setting' : 'saved-snap-off';
      await page.locator('#projectInput').setInputFiles({name:fixture.name+'.gundam-paint.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
      await page.waitForFunction(name => __paint.state.projectName===name && !__paint.state.processing,fixture.name);
      assert.equal(await snap.isChecked(), legacy, 'saved false persists; older project defaults to on');
    }
    assert.deepEqual(errors, []);
    console.log('Brush snap file://: cyan rim, 75/75 eligible boundary pixels, 0 spill; saved false and legacy defaults verified.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
