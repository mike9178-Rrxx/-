'use strict';
const assert=require('node:assert/strict');
const { chromium }=require('playwright');
const { pathToFileURL }=require('node:url');
const path=require('node:path');
const {makeRecolorFixture}=require('./recolor-fixture.cjs');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1400,height:900},offline:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
 if(await page.locator('#onboardingDismiss').isVisible()) await page.locator('#onboardingDismiss').click();
 await page.locator('#fileInput').setInputFiles(await makeRecolorFixture(page));
 await page.waitForFunction(()=>__paint.state.srcData&&!__paint.state.processing);
 await page.locator('[data-workflow="recolor"]').click();
 await page.evaluate(async()=>{await __paint.recolor.setScope('global');await __paint.recolor.setTolerance(110);});
 const pick=await page.evaluate(()=>{
 const s=__paint.state,d=s.srcData.data;
 for(let y=60;y<s.H-60;y+=3) for(let x=60;x<s.W-60;x+=3){
 const p=(y*s.W+x)*4,r=d[p],g=d[p+1],b=d[p+2];
 if(b>150&&b-r>80&&b-g>50&&r<90&&g<120)return {x,y};
 }
 });
 const pt=async(x,y)=>{await page.waitForTimeout(100);return page.evaluate(({x,y})=>{const s=__paint.state,b=document.querySelector('#view').getBoundingClientRect();return [b.left+s.panX+(x+.5)*s.zoom,b.top+s.panY+(y+.5)*s.zoom];},{x,y});};
 await page.mouse.click(...await pt(pick.x,pick.y));
 await page.waitForFunction(()=>__paint.recolor.state().count&&!__paint.recolor.state().maskPending);
 const start=await page.evaluate(()=>{
 const s=__paint.state,w=s.recolor.weights;
 for(let y=62;y<s.H-62;y++)for(let x=62;x<s.W-65;x++){
 const p=y*s.W+x;
 if([0,1,2].every(i=>w[p+i]===255))return {x,y};
 }
 });
 const brush=page.locator('#recolorSelectBrush'), eraser=page.locator('#recolorSelectEraser');
 await eraser.click();
 assert.equal(await eraser.getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('#recolorRepairDone').isHidden(),true);
 assert.equal(await page.locator('#recolorRepairStraight').isEnabled(),true);
 const diameter=page.locator('#recolorRepairDiameter');
 assert.equal(await diameter.getAttribute('max'),'160');
 await diameter.evaluate(e=>{e.value='1';e.dispatchEvent(new Event('input',{bubbles:true}));});
 await page.locator('#recolorRepairEdge').uncheck();
 const weights=()=>page.evaluate(({x,y})=>{const s=__paint.state,p=y*s.W+x;return Array.from(s.recolor.weights.slice(p,p+3));},start);
 async function drag(){await page.mouse.move(...await pt(start.x,start.y));await page.mouse.down();await page.mouse.move(...await pt(start.x+2,start.y),{steps:4});}
 await drag();
 assert.deepEqual(await weights(),[0,0,0],'eraser updates before pointerup');
 await page.waitForFunction(()=>__paint.state.recolor.previewOn && __paint.state.recolor.previewCount>0);
 const erased=await page.evaluate(({x,y})=>{
 const s=__paint.state,k=4*(y*s.W+x);
 return s.recolorPreviewImage.data.slice(k,k+12).every((v,i)=>v===s.recolorImage.data[k+i]);
 },start);
 assert.equal(erased,true,'erasing reveals the committed undercoat before pointerup');
 await page.mouse.up();
 await brush.click();
 assert.equal(await brush.getAttribute('aria-pressed'),'true');
 await drag();
 assert.deepEqual(await weights(),[255,255,255],'brush updates before pointerup');
 await page.mouse.up();
 await eraser.click();
 const straight=page.locator('#recolorRepairStraight');
 await straight.click();
 assert.equal(await straight.getAttribute('aria-pressed'),'true');
 await page.mouse.click(...await pt(start.x,start.y));
 await page.mouse.click(...await pt(start.x+2,start.y));
 assert.deepEqual(await weights(),[0,0,0],'direct straight eraser writes both endpoints and the pixel between');
 await brush.click();
 await page.mouse.click(...await pt(start.x,start.y));
 await page.mouse.click(...await pt(start.x+2,start.y));
 assert.deepEqual(await weights(),[255,255,255],'direct straight pen restores all three pixels');
 await page.keyboard.press('Escape');
 assert.equal(await brush.getAttribute('aria-pressed'),'false');
 assert.ok(await page.locator('#recolorRepairControls').isHidden());
 assert.deepEqual(await weights(),[255,255,255],'Esc preserves repaired mask');
 await page.locator('#recolorRepairBtnBar').click();
 assert.ok(await page.locator('#recolorRepairDone').isVisible(),'legacy repair still opens');
 assert.deepEqual(errors,[]);
 console.log('Direct selection: 3 px erase and restore before pointerup, no preview button, no modal, Esc preserves mask; legacy entry present.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});