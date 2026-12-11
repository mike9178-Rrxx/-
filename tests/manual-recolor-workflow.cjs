'use strict';
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { makeRecolorFixture } = require('./recolor-fixture.cjs');

async function point(page, x, y) {
  return page.evaluate(([x,y]) => {
    const s = __paint.state, rect = document.querySelector('#view').getBoundingClientRect();
    return [rect.left + s.panX + (x+.5)*s.zoom, rect.top + s.panY + (y+.5)*s.zoom];
  }, [x,y]);
}

const ready = page => page.waitForFunction(() => __paint.state.recolor.count && !__paint.state.recolor.maskPending);
const settle = page => page.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
const clickAt = async (page,x,y) => page.mouse.click(...await point(page,x,y));
async function range(page,id,n) {
  await page.locator('#'+id).evaluate((el,n) => {
    el.value = n;
    for (const t of ['input','change']) el.dispatchEvent(new Event(t,{bubbles:true}));
  }, n);
}
async function frames(page,x,y) {
  await settle(page);
  return page.evaluate(([x,y]) => {
    const s = __paint.state, c = document.querySelector('#view'), b = c.getBoundingClientRect();
    const k = (y*s.W+x)*4, raw = a => Array.from(a.slice(k,k+3));
    const at = (c,x,y) => Array.from(c.getContext('2d').getImageData(x,y,1,1).data.slice(0,3));
    return { paint:raw(s.recolorImage.data), source:raw(s.srcData.data),
      trial:s.recolor.previewOn && s.recolorPreviewCanvas ? at(s.recolorPreviewCanvas,x,y) : null,
      view:at(c,(s.panX+(x+.5)*s.zoom)*c.width/b.width,(s.panY+(y+.5)*s.zoom)*c.height/b.height),
      generation:s.recolor.timings.previewRequest || 0, overlay:__paint.recolor.state().overlayVisible };
  }, [x,y]);
}
async function trial(page,x,y) {
  const before=await page.evaluate(()=>__paint.state.recolor.timings.previewRequest || 0);
  await page.locator('#recolorPreviewBtnBar').click();
  await page.waitForFunction(id => __paint.state.recolor.previewOn && __paint.state.recolor.previewCount > 0 &&
    __paint.state.recolor.timings.previewRequest > id,before);
  const f = await frames(page,x,y);
  assert.notDeepEqual(f.trial,f.source);
  assert.deepEqual(f.paint,f.source);
  return f.trial;
}
async function nextPreview(page, generation) {
  await page.waitForFunction(previous => {
    const r = __paint.state.recolor;
    return !r.maskPending && r.previewOn && r.timings.previewRequest > previous;
  }, generation, {timeout:10000});
  return frames(page,258,145);
}

async function watchPaint(page) {
  await page.evaluate(() => {
    const s=__paint.state, c=document.querySelector('#view'), ctx=c.getContext('2d');
    const b=c.getBoundingClientRect(), scale=c.width/b.width;
    const samples=window.paintSamples=[];
    const tick=()=>{
      if (window.paintSamples!==samples) return;
      const r=s.recolor, colors=[];
      for (let x=110; x<538; x+=24) {
        const pixel=ctx.getImageData((s.panX+(x+.5)*s.zoom)*scale,(s.panY+145.5*s.zoom)*scale,1,1).data;
        colors.push(pixel[0],pixel[1],pixel[2]);
      }
      samples.push({visible:r.previewOn && r.previewCount>0,blue:__paint.recolor.state().overlayVisible,
        rgb:colors.join(), frame:r.timings.previewRequest});
      requestAnimationFrame(tick);
    };
    tick();
  });
}
async function stopWatching(page,label) {
  const trace=await page.evaluate(()=>{const a=window.paintSamples;window.paintSamples=null;return a;});
  assert.ok(trace.length>1 && trace.every(f=>f.visible && !f.blue), label+' must keep completed paint on the canvas');
  const colors=new Set(trace.map(f=>f.rgb)).size, frames=new Set(trace.map(f=>f.frame)).size;
  assert.ok(colors>=2 && frames>=2, label+' changes actual displayed pixels before mouseup');
  return {inputs:36,sampledFrames:trace.length,paintFrames:frames,visibleColors:colors};
}
async function dragPaintSlider(page,id,start,end) {
  const input=page.locator('#'+id);
  await input.scrollIntoViewIfNeeded();
  const box=await input.boundingBox(), y=box.y+box.height/2;
  const x=f=>box.x+8+f*(box.width-16);
  await watchPaint(page);
  await page.mouse.move(x(start),y); await page.mouse.down();
  for(let i=1;i<=36;i++) {
    await page.mouse.move(x(start+(end-start)*i/36),y);
    await page.waitForTimeout(18);
  }
  const report=await stopWatching(page,id);
  await page.mouse.up();
  return report;
}
async function apply(page) {
  const n = await page.evaluate(() => __paint.state.history.length);
  await page.locator('#recolorApplyBtnBar').click();
  await page.waitForFunction(n => __paint.state.history.length === n+1 && !__paint.state.recolor.count,n);
}
async function hotkey(page,key) {
  await page.locator('#view').focus();
  await page.keyboard.press(key);
}
async function downloadMatchesPaint(page) {
  const wait = page.waitForEvent('download');
  await page.locator('#exportBtn').click();
  const bytes = await readFile(await (await wait).path());
  const wrong = await page.evaluate(async bytes => {
    const img = await createImageBitmap(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
    const s = __paint.state, c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d'); ctx.drawImage(img,0,0); img.close();
    const out = ctx.getImageData(0,0,c.width,c.height).data, expected = s.recolorImage.data;
    if (out.length !== expected.length) return -1;
    let different = 0;
    for (let k=0;k<out.length;k++) if (out[k] !== expected[k]) different++;
    return different;
  }, Array.from(bytes));
  assert.equal(wrong,0,'PNG contains just the applied photograph');
}
async function neighbor(page,gap) {
  const image=await page.evaluate(gap=>{
    const c=document.createElement('canvas');c.width=320+gap;c.height=224;
    const ctx=c.getContext('2d');ctx.fillStyle='#d9dadd';ctx.fillRect(0,0,320,224);
    ctx.fillStyle='#3662ab';ctx.fillRect(48,50,105,116);
    ctx.fillStyle='#282929';ctx.fillRect(153,50,gap,116);
    ctx.fillStyle='#b9823a';ctx.fillRect(153+gap,50,107,116);
    return c.toDataURL('image/png').split(',')[1];
  },gap);
  await page.locator('#fileInput').setInputFiles({name:'generated-panels.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
  await page.waitForFunction(w=>__paint.state.W===w&&!__paint.state.processing,320+gap);
  await page.locator('[data-workflow="recolor"]').click();
  assert.equal(await page.evaluate(()=>__paint.state.photoParts.length),0);
  const crop=()=>page.evaluate(()=>{
    const s=__paint.state,c=document.querySelector('#view'),b=c.getBoundingClientRect(),ctx=c.getContext('2d');
    const scale=c.width/b.width;
    const box=ctx.getImageData(Math.ceil((s.panX+155*s.zoom)*scale),Math.ceil((s.panY+53*s.zoom)*scale),
      Math.floor(100*s.zoom*scale),Math.floor(108*s.zoom*scale));
    return ProjectPersistence.encodeBytes(box.data);
  });
  await clickAt(page,110,102); await ready(page);
  const before=await crop();
  if (!gap) await page.locator('#recolorSelectEraser').click();
  await trial(page,108,101); await apply(page);
  const info=page.locator('#recolorBarInfo');
  if(!gap) await page.waitForFunction(()=>document.querySelector('#recolorBarInfo').textContent.includes('附近'));
  await page.waitForTimeout(180); await settle(page);
  assert.equal((await info.textContent()).includes('附近'),!gap,'a dark intervening slot must not be crossed');
  if(!gap) assert.notEqual(await crop(),before,'hint really appears on the display at the neighboring panel');
  assert.equal(await page.evaluate(()=>__paint.state.recolor.count),0);
  assert.equal((await frames(page,180,107)).trial,null);
  await downloadMatchesPaint(page);
  if (!gap) {
    await clickAt(page,181,101); await ready(page);
    const b=await frames(page,184,108); assert.equal(b.trial,null); assert.ok(b.overlay); assert.deepEqual(b.source,b.paint);
    const eraser=page.locator('#recolorSelectEraser');
    assert.equal(await eraser.getAttribute('aria-pressed'),'true');
    await clickAt(page,184,108);
    assert.equal(await page.evaluate(()=>__paint.state.recolor.weights[108*__paint.state.W+184]),0,'retained eraser edits the newly picked neighbor');
    await apply(page);
    await page.waitForTimeout(220);
    assert.equal((await info.textContent()).includes('附近'),false,'the already coated first part is excluded');
  }
}

(async () => {
  const browser = await chromium.launch({channel:process.env.PAINT_TEST_BROWSER || 'msedge',headless:true});
  try {
    const page = await browser.newPage({offline:true,viewport:{width:1440,height:960},acceptDownloads:true});
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    const open=async()=> {
      await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
      const intro=page.locator('#onboardingDismiss');
      if (await intro.isVisible()) await intro.click();
      await page.locator('#fileInput').setInputFiles(await makeRecolorFixture(page));
      await page.waitForFunction(()=>__paint.state.srcData && !__paint.state.processing);
      await page.locator('[data-workflow="recolor"]').click();
    };
    await open();
    await clickAt(page,250,130); await ready(page);
    const first = await frames(page,258,145);
    assert.ok(first.overlay);
    assert.deepEqual(first.paint,first.source);
    assert.notDeepEqual(first.view,first.source,'blue selection is visible on the actual display canvas');
    await range(page,'recolorFilterExposure',-19);
    await page.waitForTimeout(200);
    const adjusted = await frames(page,258,145);
    assert.equal(adjusted.generation,first.generation,'lightness alone must not render a trial');
    assert.deepEqual(adjusted,first);
    assert.ok(await page.locator('#recolorTolerance').isVisible());
    assert.equal(await page.locator('#recolorAdvanced').evaluate(e=>e.open),false);
    const recents=page.locator('#paintLibraryRecents button');
    assert.equal(await recents.count(),0);
    await page.locator('#paintLibraryPanel > summary').click();
    for(const code of ['C2','H58']) await page.locator('#paintLibraryList [data-paint-code="'+code+'"]').click();
    await page.locator('#paintLibraryPanel > summary').click();
    await page.locator('#paintLibraryRecents [data-paint-code="C2"]').click();
    assert.deepEqual(await frames(page,258,145),first);
    const slider=page.locator('#recolorTolerance'); await slider.scrollIntoViewIfNeeded();
    // Global colour range on this gradient changes area with tolerance, avoiding a trivially flat mask.
    await page.locator('#recolorScope').selectOption('global'); await ready(page);
    const rect=await slider.boundingBox();
    await page.evaluate(()=> {
      const s=__paint.state;
      window.dragTrace=[]; window.samplingDrag=true;
      const tick=()=>{
        const r=s.recolor, c=document.querySelector('#view'), b=c.getBoundingClientRect();
        const ctx=c.getContext('2d'), pixels=[];
        for(let x=104;x<=528;x+=8) {
          const p=ctx.getImageData((s.panX+(x+.5)*s.zoom)*c.width/b.width,(s.panY+145.5*s.zoom)*c.height/b.height,1,1).data;
          pixels.push(p[0],p[1],p[2]);
        }
        window.dragTrace.push({count:r.count,colors:pixels.join(),overlay:__paint.recolor.state().overlayVisible,
          preview:r.previewOn,unsafe:r.maskPending&&!document.querySelector('#recolorApplyBtnBar').disabled});
        if(window.samplingDrag)requestAnimationFrame(tick);
      }; requestAnimationFrame(tick);
    });
    const start=rect.x+8,end=rect.x+rect.width*.61,y=rect.y+rect.height/2;
    await page.mouse.move(start,y); await page.mouse.down();
    for(let i=1;i<=80;i++) {
      await page.mouse.move(start+(end-start)*i/80,y);
      await page.waitForTimeout(12);
    }
    const held=await page.evaluate(()=>{window.samplingDrag=false;return window.dragTrace;});
    await page.mouse.up(); await ready(page);
    assert.ok(new Set(held.filter(f=>f.overlay).map(f=>f.count)).size>=2,'distinct masks visible before releasing the slider');
    assert.ok(new Set(held.filter(f=>f.overlay).map(f=>f.colors)).size>=2,'actual blue display pixels change during the drag');
    assert.ok(held.every(f=>f.overlay && !f.preview && !f.unsafe),'blue mask stays visible; stale selections cannot be applied');
    const final=await page.evaluate(()=>ProjectPersistence.encodeBytes(__paint.state.recolor.weights));
    await page.evaluate(()=>__paint.recolor.setTolerance(__paint.state.recolor.tolerance));
    assert.equal(await page.evaluate(()=>ProjectPersistence.encodeBytes(__paint.state.recolor.weights)),final,'last visible mask equals an independent rebuild at the final slider value');
    await range(page,'recolorTolerance',53); await ready(page);
    await page.locator('#recolorScope').selectOption('local'); await ready(page);
    await page.evaluate(()=>{
      document.querySelector('#recolorPreviewBtnBar').addEventListener('pointerdown',()=>{
        const start=performance.now(), s=__paint.state, c=document.querySelector('#view');
        const tick=()=>{
          const b=c.getBoundingClientRect(), k=(145*s.W+258)*4, scale=c.width/b.width;
          const pixel=c.getContext('2d').getImageData((s.panX+258.5*s.zoom)*scale,(s.panY+145.5*s.zoom)*scale,1,1).data;
          if(s.recolor.previewOn && s.recolor.previewCount && [0,1,2].every(i=>Math.abs(pixel[i]-s.recolorPreviewImage.data[k+i])<=2)) {
            window.manualPreviewMs=performance.now()-start;
          } else if(performance.now()-start<10000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }, {once:true});
    });
    await trial(page,258,145);
    await page.waitForFunction(()=>Number.isFinite(window.manualPreviewMs));
    const explicitMs=await page.evaluate(()=>Math.round(window.manualPreviewMs));
    let last=await frames(page,258,145);
    await range(page,'recolorFilterExposure',-15);
    const adjustedTrial=await frames(page,258,145);
    assert.ok(adjustedTrial.trial && !adjustedTrial.overlay,'moving exposure after explicit Preview must keep the painted frame');
    let nextFrame=await nextPreview(page,last.generation);
    assert.notDeepEqual(nextFrame.trial,last.trial);
    const exposure=await dragPaintSlider(page,'recolorFilterExposure',.26,.72);
    await page.locator('#paintLibraryPanel > summary').click();
    last=await frames(page,258,145);
    await page.locator('#paintLibraryList [data-paint-code="H58"]').click();
    nextFrame=await nextPreview(page,last.generation);
    assert.notDeepEqual(nextFrame.trial,last.trial);
    await page.locator('#paintLibraryPanel > summary').click();
    const hex=page.locator('#hexInput');
    await hex.fill('4147b1'); await hex.press('Enter');
    last=await nextPreview(page,nextFrame.generation);
    assert.notDeepEqual(last.trial,nextFrame.trial,'typed hex refreshes paint');
    await page.locator('#paintWheel').focus();
    await page.keyboard.press('ArrowRight');
    await nextPreview(page,last.generation);
    const wheelValue=await dragPaintSlider(page,'paintValue',.35,.82);
    await page.locator('#recolorScope').selectOption('global'); await ready(page);
    await trial(page,258,145);
    const threshold=await dragPaintSlider(page,'recolorTolerance',.02,.49);
    await ready(page);
    last=await frames(page,258,145);
    await page.locator('#recolorAdvanced > summary').click();
    await page.locator('label:has(#recolorSplitTolerance)').click();
    assert.ok(await page.locator('#recolorSplitTolerance').isChecked());
    await range(page,'recolorHue',26);
    await range(page,'recolorSat',38);
    await range(page,'recolorLight',54);
    await page.locator('#paintLibraryRecents [data-paint-code="C2"]').click();
    await ready(page);
    nextFrame=await nextPreview(page,last.generation);
    assert.ok(!nextFrame.overlay,'combined edits retain the preview session');
    await page.locator('label:has(#recolorSplitTolerance)').click();
    await page.locator('#recolorAdvanced > summary').click();
    await range(page,'recolorTolerance',53); await ready(page);
    await page.locator('#recolorScope').selectOption('local'); await ready(page);
    await range(page,'recolorFilterExposure',-15);
    const fresh=await trial(page,258,145);
    const fullExpected=await page.evaluate(()=>ProjectPersistence.encodeBytes(__paint.state.recolorPreviewImage.data));
    await page.locator('#paintLibraryRecents [data-paint-code="H58"]').click();
    await page.evaluate(()=>{ const slider=document.querySelector('#recolorFilterExposure');
      slider.value=23; slider.dispatchEvent(new Event('input')); });
    await range(page,'recolorTolerance',52);
    await page.locator('#recolorShowMask').click();
    await range(page,'recolorTolerance',53); await ready(page);
    await page.waitForTimeout(120);
    assert.equal((await frames(page,258,145)).trial,null,'closing cancels queued paint');
    await trial(page,258,145);
    await range(page,'recolorFilterExposure',18);
    await page.keyboard.down('Shift'); await clickAt(page,250,366); await page.keyboard.up('Shift');
    await ready(page); assert.equal((await frames(page,258,145)).trial,null,'appending ends the old trial');
    await clickAt(page,250,130); await ready(page);
    await trial(page,258,145);
    await page.evaluate(()=>{
      document.querySelector('#paintLibraryRecents [data-paint-code="C2"]').click();
      const input=document.querySelector('#recolorFilterExposure');
      input.value=-15; input.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#recolorApplyBtnBar').click();
    });
    await page.waitForFunction(()=>__paint.state.history.length===1 && !__paint.state.recolor.previewOn);
    assert.equal(await page.evaluate(()=>ProjectPersistence.encodeBytes(__paint.state.recolorImage.data)),fullExpected,
      'immediate Apply commits the latest settings for every pixel');
    assert.deepEqual((await frames(page,258,145)).paint,fresh);
    console.log(JSON.stringify({explicitMs,exposure,wheelValue,threshold}));
    await clickAt(page,250,366); await ready(page);
    const next=await frames(page,255,370);
    assert.ok(next.overlay); assert.equal(next.trial,null); assert.deepEqual(next.paint,next.source);
    assert.deepEqual(await page.evaluate(()=>[__paint.state.paintLibraryCode,__paint.state.recolor.tolerance,__paint.state.recolor.filterExposure]),['C2',53,-15]);
    const erase=page.locator('#recolorSelectEraser'), brush=page.locator('#recolorSelectBrush');
    const weight=()=>page.evaluate(()=>__paint.state.recolor.weights[366*__paint.state.W+250]);
    await trial(page,255,370);
    await erase.click();
    assert.ok((await frames(page,255,370)).trial,'arming the eraser keeps the previous picture until the first real edit');
    await page.locator('#recolorRepairEdge').uncheck(); await range(page,'recolorRepairDiameter',1);
    const old=await weight(); await clickAt(page,250,366); assert.equal(await weight(),0);
    assert.equal((await frames(page,255,370)).trial,null,'first real erasure ends the trial');
    await hotkey(page,'Control+z'); assert.equal(await weight(),old);
    await clickAt(page,250,366); assert.equal(await weight(),0);
    assert.equal((await frames(page,255,370)).trial,null);
    await trial(page,255,370); await apply(page);
    assert.equal(await erase.getAttribute('aria-pressed'),'true');
    await downloadMatchesPaint(page);
    await hotkey(page,'Control+z');
    await page.waitForFunction(()=>__paint.state.history.length===1);
    assert.deepEqual((await frames(page,255,370)).paint,next.source);
    await page.locator('#recolorModePick').click();
    await clickAt(page,250,366); await ready(page); await brush.click();
    await clickAt(page,248,327); await apply(page);
    assert.equal(await brush.getAttribute('aria-pressed'),'true');
    await clickAt(page,264,321);
    await ready(page); assert.ok(await page.evaluate(()=>__paint.state.recolor.count<=4),'armed 1 px pen begins a new brush selection');
    assert.equal((await frames(page,264,321)).trial,null);
    await neighbor(page,0);
    await neighbor(page,4);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({file:'synthetic',heldFrames:held.length,displayedMasks:new Set(held.map(f=>f.count)).size,previewBeforeCommand:false,pngDifferences:0}));
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
