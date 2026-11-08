const { chromium } = require('playwright');
const { makeRecolorFixture, name: recolorFixtureName } = require('./recolor-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const http = require('node:http');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

// ProjectPersistence 数据层先行护栏。实现缺失时这里应明确失败。
const persistenceSandbox = { window: {} };
vm.createContext(persistenceSandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'js', 'project-persistence.js'), 'utf8'), persistenceSandbox);
const ProjectPersistence = persistenceSandbox.window.ProjectPersistence;
assert.ok(ProjectPersistence, 'ProjectPersistence must be exposed');
for (const [Type, values] of [
  [Uint8Array, [0, 1, 255, 7]],
  [Uint32Array, [0, 1, 0xffffffff, 0x12345678]],
  [Int32Array, [-2147483648, -1, 0, 2147483647]]
]) {
  const source = new Type(values);
  const decoded = ProjectPersistence.decodeBytes(ProjectPersistence.encodeBytes(source), Type);
  assert.deepEqual(Array.from(decoded), Array.from(source), Type.name + ' base64 round-trip');
}
assert.throws(() => ProjectPersistence.validate({ format: 'gundam-paint-project', version: ProjectPersistence.VERSION }), /source/);
assert.throws(() => ProjectPersistence.validate({ format: 'gundam-paint-project', version: ProjectPersistence.VERSION + 1, source: {} }), /version/);
assert.throws(() => ProjectPersistence.decodeBytes('%%%not-base64%%%', Uint8Array), /base64|bytes/i);
assert.throws(() => ProjectPersistence.validate({ format: 'gundam-paint-project', version: ProjectPersistence.VERSION, source: { dataURL: 'data:image/png;base64,AA==', width: 0, height: 1 } }), /size|dimension|width|height/i);
const normalizedEmpty = ProjectPersistence.normalize(ProjectPersistence.create({ name: 'empty' }));
assert.equal(normalizedEmpty.format, 'gundam-paint-project');
assert.equal(normalizedEmpty.name, 'empty');
assert.deepEqual(Array.from(normalizedEmpty.history), []);
console.log('ProjectPersistence unit: typed-array round-trip, version/source/base64/size validation, empty normalization PASS');

const server = http.createServer((req,res) => {
  const name = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file = path.join(root, name === '/' ? 'index.html' : name);
  try { res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); res.end(fs.readFileSync(file)); }
  catch { res.statusCode=404;res.end(); }
});
(async()=>{
  for (const file of ['app.js','vision.js','segment-worker.js','color-range-recolor.js']) new vm.Script(fs.readFileSync(path.join(root,'js',file),'utf8'),{filename:file});

  // ColorRangeRecolor 单元验证：颜色范围、区域限制、亮度保持
  const sandbox={window:{}};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'js','color-range-recolor.js'),'utf8'),sandbox,{filename:'color-range-recolor.js'});
  const CRR=sandbox.window.ColorRangeRecolor;
  assert.ok(CRR);
  const makeData=(pixels)=>{
    const d=new Uint8ClampedArray(pixels.length*4);
    pixels.forEach((c,i)=>{d[i*4]=c[0];d[i*4+1]=c[1];d[i*4+2]=c[2];d[i*4+3]=255;});
    return d;
  };
  const target={r:200,g:30,b:40};
  const pixels=[[200,30,40],[120,18,24],[30,70,200],[128,128,128]];
  const data=makeData(pixels);
  const range=CRR.buildColorRangeMask(data,4,1,{target,tolerance:24});
  assert.equal(range.count,2);
  assert.ok(range.weights[0]>200 && range.weights[1]>0, '同一颜色的明暗变化应被选中');
  assert.equal(range.weights[2],0,'蓝色不应进入红色范围');
  const restricted=CRR.buildColorRangeMask(data,4,1,{target,tolerance:24,restrict:true,regionMask:new Uint8Array([1,0,0,0])});
  assert.equal(restricted.count,1,'Restrict To Region 只保留选区内的颜色');
  assert.equal(restricted.weights[1],0,'选区外的同色像素必须被排除');
  const noRegion=CRR.buildColorRangeMask(data,4,1,{target,tolerance:24,restrict:true,regionMask:new Uint8Array(4)});
  assert.equal(noRegion.count,0,'空选区不应产生颜色范围');
  const wide=CRR.buildColorRangeMask(data,4,1,{target,tolerance:100});
  assert.ok(wide.count>=range.count);
  const cleaned=CRR.buildColorRangeMask(data,4,1,{target,tolerance:24,minComponent:12});
  assert.equal(cleaned.count,0,'minComponent 应清掉孤立色点');
  const outline=CRR.buildSelectionOutline(range.weights,4,1,{threshold:16});
  assert.ok(outline && outline.length>=8,'Color Range Selection 应生成线框线段');

  const grad=makeData([[220,40,50],[90,20,25]]);
  const beforeLuma=[0,1].map(i=>0.299*grad[i*4]+0.587*grad[i*4+1]+0.114*grad[i*4+2]);
  const transfer=CRR.selectiveColorTransfer(grad,2,1,{weights:new Uint8Array([255,255]),count:2},target,{r:40,g:210,b:60},{collect:true});
  assert.equal(transfer.count,2);
  assert.ok(transfer.idx && transfer.old && transfer.new);
  for(let i=0;i<2;i++){
    const luma=0.299*grad[i*4]+0.587*grad[i*4+1]+0.114*grad[i*4+2];
    assert.ok(Math.abs(luma-beforeLuma[i])<=2,'Selective Color Transfer 必须锁定原图相对亮度');
  }
  const luma0=0.299*grad[0]+0.587*grad[1]+0.114*grad[2];
  const luma1=0.299*grad[4]+0.587*grad[5]+0.114*grad[6];
  assert.ok(beforeLuma[0]-beforeLuma[1]>40);
  assert.ok(luma0-luma1>40,'明暗梯度不能被抹平');

  // 低饱和目标（白色装甲）也应被染色，同时锁定亮度
  const white=makeData([[230,230,230],[120,120,120]]);
  const whiteBefore=0.299*white[0]+0.587*white[1]+0.114*white[2];
  CRR.selectiveColorTransfer(white,2,1,{weights:new Uint8Array([255,255]),count:2},{r:230,g:230,b:230},{r:200,g:16,b:46});
  const whiteAfter=0.299*white[0]+0.587*white[1]+0.114*white[2];
  assert.ok(white[0]>white[2]+20,'白色装甲应被染成红色');
  assert.ok(Math.abs(whiteAfter-whiteBefore)<=2,'白色装甲改色后仍应保持原亮度');
  console.log('ColorRangeRecolor unit: Color Range Selection, Restrict To Region, luminance-preserving transfer PASS');
  await new Promise(r=>server.listen(8766,'127.0.0.1',r));
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge', headless:true});
  try {
    for (const mode of ['http','file','fallback']) {
      const page=await browser.newPage({viewport:{width:1366,height:900}});
      if(mode==='fallback') await page.addInitScript(()=>{window.Worker=class {constructor(){throw new Error('Worker unavailable');}};});
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.goto(mode!=='file'?'http://127.0.0.1:8766/':require('node:url').pathToFileURL(path.join(root,'index.html')).href);
      assert.equal((await page.locator('.recolor-sec h2').textContent()).trim(),'选择性改色');
      assert.match(await page.locator('.recolor-sec .sec-note').textContent(),/Selective Recolor/);
      assert.match(await page.locator('.recolor-restrict-label').textContent(),/限定在当前选区/);
      assert.match(await page.locator('.recolor-restrict-label').textContent(),/Restrict To Region/);
      assert.match(await page.locator('.recolor-module').textContent(),/ColorRangeRecolor/);
      await page.evaluate(()=>window.__paint.sample(false));
      await page.waitForFunction(()=>window.__paint.state.labels && !window.__paint.state.processing);
      const stats=await page.evaluate(()=>window.__paint.stats());assert(stats.regions>1);
      const memory=await page.evaluate(()=>({
        small:__paint.estimateImageBytes(64,64),
        medium:__paint.estimateImageBytes(1000,1000),
        large:__paint.estimateImageBytes(2000,2000),
        runtime:__paint.estimateRuntimeBytes(),
        budget:__paint.state.memoryBudgetBytes,
        history:__paint.estimateHistoryBytes([{type:'recolor',idx:new Uint32Array(10),old:new Uint32Array(10),new:new Uint32Array(10)}])
      }));
      assert.ok(memory.small < memory.medium && memory.medium < memory.large);
      assert.ok(memory.large <= memory.budget);
      assert.equal(memory.history, 120);
      assert.equal(await page.evaluate(({runtime, budget}) => __paint.canAllocateProjectBytes(budget - runtime + 1), memory), false);
      const cancelled=await page.evaluate(()=>{const before=__paint.stats().pipelineGen;__paint.run({detect:true});__paint.cancelPendingPipeline('regression');return {advanced:__paint.stats().pipelineGen>before,processing:__paint.state.processing};});
      assert.equal(cancelled.advanced,true);
      assert.equal(cancelled.processing,false);
      const worker=await page.evaluate(async()=>{
        const s=__paint.state;
        const before=new Int32Array(s.labels);
        __paint.run({detect:false});
        await new Promise(r=>{const id=setInterval(()=>{if(!s.processing){clearInterval(id);r();}},20);});
        return {equal:before.every((v,i)=>v===s.labels[i]), regions:s.regionCount};
      });assert(worker.equal);
      await page.evaluate(()=>{
        const s=__paint.state;const p=s.labels.findIndex((v,i)=>v>0 && !s.mask[i] && !(s.bgMask && s.bgMask[i]));
        __paint.setColor('#c8102e');__paint.fillAt(p%s.W,Math.floor(p/s.W));
      });
      const painted=await page.evaluate(()=>__paint.stats().painted);assert(painted>0);
      await page.evaluate(()=>__paint.undo());assert.equal(await page.evaluate(()=>__paint.stats().painted),0);
      await page.evaluate(()=>__paint.redo());assert.equal(await page.evaluate(()=>__paint.stats().painted),painted);
      await page.locator('#openBtn').focus();await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>__paint.state.compareHold),false);
      await page.locator('#view').focus();await page.keyboard.down('Tab');assert.equal(await page.evaluate(()=>__paint.state.compareHold),true);await page.keyboard.up('Tab');
      assert.equal(await page.evaluate(()=>__paint.state.compareHold),false);
      await page.evaluate(()=>{__paint.run({detect:false});__paint.run({detect:true});__paint.run({detect:false});});
      await page.waitForFunction(()=>!__paint.state.processing);assert((await page.evaluate(()=>__paint.stats().regions))>1);
      await page.evaluate(()=>{__paint.run({detect:true});__paint.sample(false);});
      await page.waitForFunction(()=>__paint.state.labels && !__paint.state.processing);
      assert.equal(await page.evaluate(()=>__paint.stats().painted),0);
      await page.locator('#mode3d').click();
      await page.locator('label').filter({has:page.locator('#chkManual')}).click();
      await page.waitForFunction(()=>!__paint.state.processing);
      await page.evaluate(()=>__paint.setTool('pen'));
      await page.locator('#penGeom').selectOption('rect');
      const coords=await page.evaluate(()=>{
        const s=__paint.state,r=document.querySelector('#view').getBoundingClientRect();
        return {x:r.left+s.panX+300*s.zoom,y:r.top+s.panY+300*s.zoom,dx:100*s.zoom,dy:100*s.zoom};
      });
      await page.mouse.move(coords.x,coords.y);await page.mouse.down();await page.mouse.move(coords.x+coords.dx,coords.y+coords.dy,{steps:5});await page.mouse.up();
      await page.waitForFunction(()=>!__paint.state.processing);
      assert.equal(await page.evaluate(()=>__paint.state.penPaths.length),1);
      await page.evaluate(()=>{__paint.setColor('#123a6b');__paint.fillAt(350,350);});
      assert((await page.evaluate(()=>__paint.stats().painted))>0);
      await page.evaluate(()=>__paint.undo());
      assert.equal(await page.evaluate(()=>__paint.stats().painted),0);
      await page.evaluate(()=>__paint.redo());

      const stressStart = await page.evaluate(() => __paint.estimateRuntimeBytes());
      for (let cycle = 0; cycle < 10; cycle++) {
        await page.evaluate(() => __paint.sample(false));
        await page.waitForFunction(() => __paint.state.labels && !__paint.state.processing);
        await page.evaluate(() => __paint.run({ detect: true }));
        await page.waitForFunction(() => !__paint.state.processing);
      }
      const stressEnd = await page.evaluate(() => ({ bytes: __paint.estimateRuntimeBytes(), errors: window.__paint.state.pipelineCancelReason }));
      assert.ok(stressEnd.bytes <= memory.budget);
      assert.ok(stressEnd.bytes <= Math.max(stressStart * 1.5, 1));

      if (mode==='http') {
        await page.setInputFiles('#fileInput', await makeRecolorFixture(page));
        await page.waitForFunction(fixtureName=>__paint.state.name===fixtureName && __paint.state.labels && !__paint.state.processing, recolorFixtureName);
        const probe=await page.evaluate(()=>{
          const s=__paint.state,d=s.srcData.data;
          for(let y=40;y<s.H-40;y+=4) for(let x=40;x<s.W-40;x+=4){
            const k=(y*s.W+x)*4,r=d[k],g=d[k+1],b=d[k+2];
            if(b>150 && b-r>80 && b-g>50 && r<90 && g<120) return {x,y};
          }
          return null;
        });
        assert.ok(probe,'3D 图中应能找到一个蓝色装甲像素');
        const range=await page.evaluate(({x,y})=>{
          __paint.recolor.setRestrict(false);
          __paint.recolor.setTolerance(24);
          __paint.recolor.sample(x,y);
          return __paint.recolor.state();
        },probe);
        assert.ok(range.count>500,'Color Range Selection 应选中一整块装甲');
        assert.ok(range.outlineSegments>0,'取色后应生成颜色范围线框');
        assert.equal(range.previewCount,0,'取色后不应自动改色');
        const oldPixel=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        await page.evaluate(()=>__paint.setColor('#c8102e'));
        assert.equal((await page.evaluate(()=>__paint.recolor.state())).previewCount,0,'只选颜色不应自动改色');
        assert.deepEqual(await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe),oldPixel);
        await page.evaluate(()=>__paint.recolor.preview());
        await page.waitForFunction(()=>__paint.recolor.state().previewCount>0);
        assert.deepEqual(await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe),oldPixel,'预览不能写入底图');
        const samples=await page.evaluate(()=>{
          const s=__paint.state,w=s.recolor.weights,d=s.recolorImage.data;
          const idx=[],step=Math.max(1,Math.floor(w.length/40000));
          for(let p=0;p<w.length && idx.length<400;p+=step) if(w[p]) idx.push(p);
          return {idx,l:idx.map(p=>0.299*d[p*4]+0.587*d[p*4+1]+0.114*d[p*4+2])};
        });
        assert.ok(samples.idx.length>100);
        await page.evaluate(()=>__paint.recolor.apply());
        const newPixel=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        assert.ok(newPixel.r>oldPixel.r+20 && newPixel.b<oldPixel.b-20,'蓝色应迁移为红色');
        const afterL=await page.evaluate(idx=>{
          const d=__paint.state.recolorImage.data;
          return idx.map(p=>0.299*d[p*4]+0.587*d[p*4+1]+0.114*d[p*4+2]);
        },samples.idx);
        let maxDelta=0;
        for(let i=0;i<afterL.length;i++) maxDelta=Math.max(maxDelta,Math.abs(afterL[i]-samples.l[i]));
        assert.ok(maxDelta<=2,'Selective Color Transfer 必须保持每个像素的亮度（误差 '+maxDelta+'）');
        assert.ok(new Set(samples.l.map(v=>Math.round(v/4))).size>10,'原图明暗梯度不能被抹平');
        await page.evaluate(()=>__paint.undo());
        const restored=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        assert.deepEqual(restored,oldPixel,'撤销应恢复选择性改色');

        const rect=await page.evaluate(({x,y})=>({
          x0:Math.max(0,x-80),y0:Math.max(0,y-80),
          x1:Math.min(__paint.state.W-1,x+80),y1:Math.min(__paint.state.H-1,y+80)
        }),probe);
        const restricted=await page.evaluate(({x,y,x0,y0,x1,y1})=>{
          __paint.selectRect(x0,y0,x1,y1);
          __paint.recolor.setRestrict(true);
          __paint.recolor.setTolerance(26);
          __paint.recolor.sample(x,y);
          return __paint.recolor.state();
        },Object.assign({x:probe.x,y:probe.y},rect));
        assert.ok(restricted.count>0 && restricted.count<range.count*0.7,'Restrict To Region 应缩小颜色范围');
        assert.ok(restricted.outlineSegments>0,'区域限制后应重新生成线框');
        const outside=await page.evaluate(()=>{
          const s=__paint.state,w=s.recolor.weights,m=s.selMask;
          if(!w||!m) return -1;
          let n=0;for(let p=0;p<w.length;p++) if(w[p]&&!m[p]) n++;
          return n;
        });
        assert.equal(outside,0,'颜色范围不能越过 Restrict To Region 选区');
        const outsideProbe=await page.evaluate(({x0,y0,x1,y1})=>{
          const s=__paint.state,d=s.srcData.data;
          for(let y=40;y<s.H-40;y+=4) for(let x=40;x<s.W-40;x+=4){
            if(x>=x0-20&&x<=x1+20&&y>=y0-20&&y<=y1+20) continue;
            const k=(y*s.W+x)*4,r=d[k],g=d[k+1],b=d[k+2];
            if(b>150 && b-r>80 && b-g>50 && r<90 && g<120) return {x,y};
          }
          return null;
        },rect);
        assert.ok(outsideProbe,'选区外应还有同色装甲用于对比');
        const outsideBefore=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),outsideProbe);
        await page.evaluate(()=>__paint.recolor.apply());
        const outsideAfter=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),outsideProbe);
        assert.deepEqual(outsideAfter,outsideBefore,'Restrict To Region 外的同色像素不能被修改');
        const insideAfter=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        assert.ok(insideAfter.r>oldPixel.r+20,'选区内目标颜色应被修改');
        await page.evaluate(()=>__paint.recolor.reset());
        const diff=await page.evaluate(()=>{
          const s=__paint.state,a=s.recolorImage.data,b=s.srcData.data;
          let n=0;for(let k=0;k<a.length;k+=4) if(a[k]!==b[k]||a[k+1]!==b[k+1]||a[k+2]!==b[k+2]) n++;
          return n;
        });
        assert.equal(diff,0,'重置改色应恢复原图颜色');
        assert.equal(await page.evaluate(()=>__paint.state.history.length>0),true);
      }

      const downloadPromise=page.waitForEvent('download');await page.evaluate(()=>__paint.exportPNG());const download=await downloadPromise;assert(download.suggestedFilename().endsWith('.png'));
      assert.deepEqual(errors,[]);
      console.log(mode+': sample, segmentation repeatability, fill, undo/redo, keyboard, queued pipeline, image replacement, 3D manual rectangle, PNG export PASS');

      await page.close();
    }
  } finally {await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});


