const { chromium } = require('playwright');
const { makeRecolorFixture, name: recolorFixtureName } = require('./recolor-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const http = require('node:http');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
require('./recolor-quality.cjs');
require('./connected-recolor-unit.cjs');
require('./edge-recovery-unit.cjs');
require('./material-holes-unit.cjs');
require('./part-selection-unit.cjs');
require('./local-part-unit.cjs');
require('./photo-background-unit.cjs');
require('./neutral-paint-contour-unit.cjs');
require('./local-face-bridge-unit.cjs');
require('./small-fold-unit.cjs');
require('./fold-band-unit.cjs');
require('./chest-paint-selection-unit.cjs');
require('./local-part-stress.cjs');
require('./dark-chroma-unit.cjs');
require('./dark-contrast-unit.cjs');
require('./face-paint-unit.cjs');
require('./tone-transfer-unit.cjs');
require('./repaint-repeat-unit.cjs');
require('./paint-reference-repair-unit.cjs');
require('./same-swatch-unit.cjs');
require('./chest-fixed-tint.cjs');
require('./photo-relief-unit.cjs');
require('./contour-weights-unit.cjs');
require('./contour-range-unit.cjs');
require('./material-tone-coverage-unit.cjs');
require('./material-tone-unit.cjs');
require('./linear-paint-unit.cjs');
require('./linear-tint-unit.cjs');
require('./light-fidelity-unit.cjs');
require('./recolor-scope-unit.cjs').run().catch(error => { console.error(error); process.exitCode = 1; });

// ProjectPersistence 数据层先行护栏。实现缺失时这里应明确失败。
const persistenceSandbox = { window: {} };
vm.createContext(persistenceSandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'js', 'palette-variants.js'), 'utf8'), persistenceSandbox);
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
assert.throws(() => ProjectPersistence.decodeBytes('AA=A', Uint8Array), /base64|bytes/i);
assert.throws(() => ProjectPersistence.validate({ format: 'gundam-paint-project', version: ProjectPersistence.VERSION, source: { dataURL: 'data:image/png;base64,AA==', width: 0, height: 1 } }), /size|dimension|width|height/i);
const normalizedEmpty = ProjectPersistence.normalize(ProjectPersistence.create({ name: 'empty' }));
assert.equal(normalizedEmpty.format, 'gundam-paint-project');
assert.equal(normalizedEmpty.name, 'empty');
assert.deepEqual(Array.from(normalizedEmpty.history), []);
assert.ok(normalizedEmpty.id, 'new projects have a stable identity');
assert.equal(ProjectPersistence.normalize(JSON.parse(JSON.stringify(normalizedEmpty))).id, normalizedEmpty.id);
const legacyProject = Object.assign({}, normalizedEmpty);
delete legacyProject.id;
delete legacyProject.variants;
delete legacyProject.currentVariantId;
const normalizedLegacy = ProjectPersistence.normalize(legacyProject);
assert.ok(normalizedLegacy.id, 'legacy projects receive an identity when normalized');
assert.deepEqual(Array.from(normalizedLegacy.variants), []);
assert.equal(normalizedLegacy.currentVariantId, '');
assert.notEqual(ProjectPersistence.create({ name: 'empty' }).id, normalizedEmpty.id);
console.log('ProjectPersistence unit: typed-array round-trip, version/source/base64/size validation, empty normalization PASS');

const diagnosticsSandbox = { window: {} };
vm.createContext(diagnosticsSandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'js', 'color-range-recolor.js'), 'utf8'), diagnosticsSandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'js', 'vision.js'), 'utf8'), diagnosticsSandbox);
const ColorRangeRecolor = diagnosticsSandbox.window.ColorRangeRecolor;
const Vision = diagnosticsSandbox.window.Vision;
const diagWeights = new Uint8Array([255, 255, 0, 0, 0, 0, 255, 255, 0]);
const diagLabels = new Uint32Array([1, 1, 0, 0, 0, 0, 2, 2, 0]);
const diagPixels = new Uint8ClampedArray([
  230, 20, 30, 255, 220, 30, 40, 255, 0, 0, 0, 255,
  0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255,
  20, 30, 220, 255, 30, 40, 210, 255, 255, 255, 255, 255
]);
const diagnostics = ColorRangeRecolor.measureSelection(diagWeights, diagLabels, 3, 3, {
  data: diagPixels,
  backgroundMask: new Uint8Array([0, 0, 1, 1, 1, 1, 0, 0, 1]),
  selectionMask: new Uint8Array([1, 1, 1, 1, 1, 1, 1, 0, 1])
});
assert.equal(diagnostics.count, 4);
assert.deepEqual(Array.from(diagnostics.regionIds), [1, 2]);
assert.equal(diagnostics.componentCount, 2);
assert.equal(diagnostics.backgroundOverlap, 0);
assert.equal(diagnostics.selectionOverlap, 1);
assert.ok(diagnostics.lowSaturationRatio < 0.5);
const emptyDiagnostics = ColorRangeRecolor.measureSelection(new Uint8Array(9), diagLabels, 3, 3);
assert.equal(emptyDiagnostics.count, 0);
assert.equal(emptyDiagnostics.componentCount, 0);
assert.equal(emptyDiagnostics.bbox, null);
assert.deepEqual(Array.from(diagWeights), [255, 255, 0, 0, 0, 0, 255, 255, 0], 'measurement preserves input weights');
const lineDiagnostics = ColorRangeRecolor.measureSelection(new Uint8Array([255, 255]), new Uint32Array([0, 0]), 2, 1, {
  backgroundMask: new Uint8Array([0, 1]),
  selectionMask: new Uint8Array([1, 1]),
  data: new Uint8ClampedArray([255, 255, 255, 255, 230, 230, 230, 255])
});
assert.equal(lineDiagnostics.backgroundOverlap, 1, 'an explicit background mask must distinguish lines from background');
assert.equal(lineDiagnostics.selectionOverlap, 0);
assert.equal(lineDiagnostics.lowSaturationRatio, 1, 'white and gray highlights are low saturation');
const largeWeights = new Uint8Array(64 * 64).fill(255);
largeWeights[32] = 0;
const largeDiagnostics = ColorRangeRecolor.measureSelection(largeWeights, null, 64, 64);
assert.equal(largeDiagnostics.count, 4095);
assert.equal(largeDiagnostics.componentCount, 1);
assert.equal(JSON.stringify(largeDiagnostics.bbox), JSON.stringify({ x0: 0, y0: 0, x1: 63, y1: 63 }));
const excludedWeights = ColorRangeRecolor.excludeComponent(diagWeights, 3, 3, 0, 0);
assert.equal(excludedWeights[0], 0);
assert.equal(excludedWeights[6], 255);
assert.deepEqual(Array.from(diagWeights), [255, 255, 0, 0, 0, 0, 255, 255, 0], 'exclusion preserves original weights');
assert.deepEqual(Array.from(ColorRangeRecolor.excludeComponent(diagWeights, 3, 3, -1, -1)), Array.from(diagWeights), 'outside clicks preserve the range');
assert.deepEqual(Array.from(ColorRangeRecolor.excludeComponent(diagWeights, 3, 3, 2, 2)), Array.from(diagWeights), 'unmarked clicks preserve the range');
const isolatedWeights = new Uint8Array([255, 0, 255, 0, 0, 255]);
const isolatedDiagnostics = ColorRangeRecolor.measureSelection(isolatedWeights, null, 3, 2);
assert.equal(isolatedDiagnostics.componentCount, 2);
assert.deepEqual(Array.from(ColorRangeRecolor.excludeComponent(isolatedWeights, 3, 2, 0, 0)), [0, 0, 255, 0, 0, 255]);
const segmentation = Vision.measureSegmentation(diagLabels, new Uint8Array([0, 0, 1, 1, 1, 1, 0, 0, 1]), 3, 3, 2);
assert.equal(segmentation.regionCount, 2);
assert.equal(segmentation.backgroundPixels, 5);
console.log('Diagnostics unit: selection measurement, component exclusion, segmentation measurement PASS');

const paletteSandbox = { window: {} };
vm.createContext(paletteSandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'js', 'palette-variants.js'), 'utf8'), paletteSandbox);
const PaletteVariants = paletteSandbox.window.PaletteVariants;
const paletteColors = new Uint32Array(16);
paletteColors[0] = 0xff123456;
const paletteVariant = PaletteVariants.create({ name: '蓝白测试', width: 4, height: 4, colors: paletteColors, settings: { workflow: 'lineart' } });
assert.equal(PaletteVariants.validate(paletteVariant, 4, 4), true);
assert.equal(PaletteVariants.clone(paletteVariant).id, paletteVariant.id);
assert.ok(PaletteVariants.estimateBytes(paletteVariant) > 0);
assert.equal(PaletteVariants.limit([paletteVariant], 96 * 1024 * 1024).length, 1);
assert.throws(() => PaletteVariants.create({ name: '', width: 4, height: 4, colors: paletteColors }), /name/);
assert.throws(() => PaletteVariants.limit([paletteVariant, Object.assign({}, paletteVariant)], 96 * 1024 * 1024), /duplicate/);
assert.throws(() => PaletteVariants.validate(paletteVariant, 8, 2), /dimension/);
assert.throws(() => PaletteVariants.create({ name: '尺寸错误', width: 3, height: 3, colors: paletteColors }), /length/);
assert.throws(() => PaletteVariants.create({ name: '单边尺寸', width: 4, colors: paletteColors }), /dimension/);
assert.throws(() => PaletteVariants.limit([paletteVariant], PaletteVariants.estimateBytes(paletteVariant) - 1), /budget/);
assert.equal(PaletteVariants.DEFAULT_MAX_BYTES, 96 * 1024 * 1024);
const eightVariants = Array.from({ length: 8 }, (_, index) => Object.assign({}, paletteVariant, { id: 'variant-' + index }));
assert.equal(PaletteVariants.limit(eightVariants).length, 8);
assert.throws(() => PaletteVariants.limit(eightVariants.concat([Object.assign({}, paletteVariant, { id: 'variant-9' })])), /count/);
const paletteClone = PaletteVariants.clone(paletteVariant);
paletteClone.settings.workflow = 'recolor';
assert.equal(paletteVariant.settings.workflow, 'lineart', 'cloned settings are isolated');
paletteColors[0] = 0;
assert.notEqual(ProjectPersistence.decodeBytes(paletteVariant.colors.data, Uint32Array)[0], 0, 'capture owns its encoded colors');
const malformedVariant = Object.assign({}, paletteVariant, {
  width: 3, height: 1, colors: { type: 'Uint32Array', data: 'AAAAAAAAAAAAAA=A' }
});
assert.throws(() => PaletteVariants.validate(malformedVariant), /base64/);
assert.throws(() => PaletteVariants.validate(Object.assign({}, paletteVariant, { recolorData: {} })), /recolor/);
assert.throws(() => PaletteVariants.validate(Object.assign({}, paletteVariant, { recolorData: 'data:image/jpeg;base64,AA==' })), /recolor/);
assert.throws(() => PaletteVariants.validate(Object.assign({}, paletteVariant, { recolorData: 'data:image/png;base64,AA=A' })), /base64/);
assert.equal(PaletteVariants.validate(Object.assign({}, paletteVariant, { recolorData: 'data:image/png;base64,AA==' })), true);
const largeColors = new Uint32Array(256 * 256);
largeColors[largeColors.length - 1] = 0xffabc123;
const largeVariant = PaletteVariants.create({ name: '大数据', width: 256, height: 256, colors: largeColors });
assert.equal(PaletteVariants.validate(largeVariant, 256, 256), true);
assert.equal(ProjectPersistence.decodeBytes(largeVariant.colors.data, Uint32Array)[largeColors.length - 1], 0xffabc123);

const variantProject = ProjectPersistence.create({
  name: '方案工程',
  source: { dataURL: 'data:image/png;base64,AA==', width: 4, height: 4 },
  variants: [paletteVariant], currentVariantId: paletteVariant.id
});
const variantRoundTrip = ProjectPersistence.normalize(JSON.parse(JSON.stringify(variantProject)));
assert.equal(variantRoundTrip.id, variantProject.id);
assert.equal(variantRoundTrip.variants[0].id, paletteVariant.id);
assert.equal(variantRoundTrip.currentVariantId, paletteVariant.id);
assert.throws(() => ProjectPersistence.normalize(Object.assign({}, variantProject, {
  variants: [paletteVariant, paletteClone]
})), /duplicate/);
assert.throws(() => ProjectPersistence.normalize(Object.assign({}, variantProject, { variants: eightVariants.concat([paletteVariant]) })), /count/);
assert.throws(() => ProjectPersistence.normalize(Object.assign({}, variantProject, {
  source: { dataURL: 'data:image/png;base64,AA==', width: 8, height: 2 }
})), /dimension/);
assert.throws(() => ProjectPersistence.normalize(Object.assign({}, variantProject, { currentVariantId: 'missing-variant' })), /currentVariantId/);
assert.throws(() => ProjectPersistence.normalize(Object.assign({}, variantProject, { currentVariantId: 7 })), /currentVariantId/);
assert.throws(() => ProjectPersistence.create({ currentVariantId: 0 }), /currentVariantId/);
assert.throws(() => ProjectPersistence.create({ variants: {} }), /variants/);
const sourceIdentityVariant = PaletteVariants.create({ name: '来源标识', width: 4, height: 4, colors: new Uint32Array(16), sourceProjectId: variantProject.id });
const sourceIdentityProject = ProjectPersistence.create(Object.assign({}, variantProject, { variants: [sourceIdentityVariant], currentVariantId: sourceIdentityVariant.id }));
assert.equal(ProjectPersistence.normalize(JSON.parse(JSON.stringify(sourceIdentityProject))).variants[0].sourceProjectId, variantProject.id);
console.log('PaletteVariants unit: create, validate, clone, byte estimate, duplicate and budget guards PASS');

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

  const linearLight=rgb=>{
    const [r,g,b]=rgb.map(code=>code<=10 ? code/3294.6 : ((code/255+.055)/1.055)**2.4);
    const y=.2126*r+.7152*g+.0722*b;
    return y>(6/29)**3 ? 116*Math.cbrt(y)-16 : (29/3)**3*y;
  };
  const lightAt=(pixels,i)=>linearLight(Array.from(pixels.subarray(i*4,i*4+3)));
  const grad=makeData([[220,40,50],[90,20,25]]);
  const beforeLuma=[0,1].map(i=>lightAt(grad,i));
  const green={r:40,g:210,b:60};
  const transfer=CRR.selectiveColorTransfer(grad,2,1,{weights:new Uint8Array([255,255]),count:2},{r:220,g:40,b:50},green,{mode:'color-filter',collect:true});
  assert.equal(transfer.count,2);
  assert.ok(transfer.idx && transfer.old && transfer.new);
  const luma0=lightAt(grad,0), luma1=lightAt(grad,1);
  assert.ok(beforeLuma[0]-beforeLuma[1]>25);
  assert.ok(Math.abs(luma0-linearLight([40,210,60]))<.55,'selected diffuse surface becomes the target paint lightness');
  assert.ok(Math.abs((luma0-luma1)-(beforeLuma[0]-beforeLuma[1]))<.55,'drawable contrast is preserved');

  const white=makeData([[230,230,230],[120,120,120]]);
  CRR.selectiveColorTransfer(white,2,1,{weights:new Uint8Array([255,255]),count:2},{r:230,g:230,b:230},{r:200,g:16,b:46},{mode:'color-filter'});
  assert.ok(white[0]>white[2]+20,'white armor takes the selected red hue');
  assert.ok(Math.abs(lightAt(white,0)-linearLight([200,16,46]))<.55,'white armor takes the target paint lightness');
  console.log('ColorRangeRecolor unit: Color Range Selection, Restrict To Region, swatch-anchored transfer PASS');
  await new Promise(r=>server.listen(8766,'127.0.0.1',r));
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge', headless:true});
  try {
    for (const mode of ['http','file','fallback']) {
      const page=await browser.newPage({viewport:{width:1366,height:900}});
      if(mode==='fallback') await page.addInitScript(()=>{window.Worker=class {constructor(){throw new Error('Worker unavailable');}};});
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.goto(mode!=='file'?'http://127.0.0.1:8766/':require('node:url').pathToFileURL(path.join(root,'index.html')).href);
      assert.equal((await page.locator('#recolorScopeCaption').textContent()).trim(),'选取范围');
      assert.deepEqual(await page.locator('#recolorScope option').allTextContents(), ['单块装甲','框内同色','全图同色']);
      assert.equal((await page.locator('#recolorTargetLabel').textContent()).trim(),'邻域代表色');
      assert.equal(await page.locator('#chkRecolorRestrict').count(),1);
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
        const reflectionImage = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 72; canvas.height = 44;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#303744'; ctx.fillRect(0, 0, 72, 44);
          ctx.fillStyle = '#c3b4e1'; ctx.fillRect(6, 8, 30, 28);
          for (const [radius, color] of [[3, '#d3c7eb'], [2, '#e7e2f6'], [1, '#ffffff']]) {
            ctx.fillStyle = color;
            ctx.fillRect(21 - radius, 22 - radius, 2 * radius + 1, 2 * radius + 1);
          }
          ctx.fillStyle = '#ffffff'; ctx.fillRect(44, 8, 22, 28);
          return canvas.toDataURL().split(',')[1];
        });
        await page.setInputFiles('#fileInput', {
          name: 'reflection-pick.png', mimeType: 'image/png', buffer: Buffer.from(reflectionImage, 'base64')
        });
        await page.waitForFunction(() => __paint.state.name === 'reflection-pick.png' && !__paint.state.processing);
        const reflectionPicks = await page.evaluate(async () => {
          const tool = __paint.recolor, s = __paint.state;
          __paint.setTool('recolor');
          await tool.setRestrict(false);
          await tool.setTolerance(40);
          await tool.setCoverage(70);
          await tool.setEdgeExpand(0);
          await tool.sample(21, 22);
          const highlight = { target: tool.state().targetHex, click: [s.recolor.seeds[0].x, s.recolor.seeds[0].y],
            body: s.recolor.weights[22 * s.W + 12], background: s.recolor.weights[22 * s.W + 39],
            debug: { seed: [tool.state().debug.seed.x, tool.state().debug.seed.y], scope: tool.state().debug.scope,
              wholePart: tool.state().debug.wholePart } };
          await tool.sample(55, 22);
          const white = tool.state().targetHex;
          await tool.sample(21, 22);
          __paint.selectRect(8, 16, 17, 27, true);
          await tool.setTolerance(40);
          return { highlight, white, clippedPick: tool.state().count };
        });
        assert.deepEqual(reflectionPicks, {
          highlight: { target: '#c3b4e1', click: [21, 22], body: 255, background: 0,
            debug: { seed: [21, 22], scope: 'local', wholePart: false } }, white: '#ffffff', clippedPick: 0
        }, '局部纯白反光可从原漆邻域取样，正常白色面仍可直接取白，参考点也不能越过选区');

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
        const range=await page.evaluate(async ({x,y})=>{
          __paint.setTool('recolor');
          await __paint.recolor.setRestrict(false);
          await __paint.recolor.setTolerance(24);
          await __paint.recolor.sample(x,y);
          return __paint.recolor.state();
        },probe);
        assert.ok(range.count>0,'Color Range Selection 应选中取色点所在装甲');
        assert.ok(range.previewCount>0 && range.previewOn,'取色后直接试色');
        assert.equal(range.overlayVisible,false,'默认不叠加高亮');
        const oldPixel=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        assert.deepEqual(oldPixel,await page.evaluate(({x,y})=>__paint.originalPixel(x,y),probe),'取色试色不写入底图');
        await page.evaluate(()=>__paint.recolor.setTransferMode('color-filter'));
        const oldFrame=await page.evaluate(()=>__paint.state.recolor.timings.previewRequest);
        await page.evaluate(()=>__paint.setColor('#c8102e'));
        await page.waitForFunction(oldFrame=>__paint.state.recolor.previewCount>0 && __paint.state.recolor.timings.previewRequest>oldFrame,oldFrame);
        assert.deepEqual(await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe),oldPixel,'预览不能写入底图');
        const samples=await page.evaluate(()=>{
          const s=__paint.state,w=s.recolor.weights,d=s.recolorImage.data;
          const idx=[],step=Math.max(1,Math.floor(w.length/40000));
          for(let p=0;p<w.length && idx.length<400;p+=step) if(w[p]) idx.push(p);
          const ref=ColorRangeRecolor.toRgb(s.recolor.target), preview=s.recolorPreviewImage.data;
          return {idx, weights:idx.map(p=>w[p]), reference:[ref.r,ref.g,ref.b],
            rgb:idx.map(p=>Array.from(d.subarray(p*4,p*4+3))),
            preview:idx.map(p=>Array.from(preview.subarray(p*4,p*4+3)))};
        });
        assert.ok(samples.idx.length>0);
        await page.evaluate(()=>__paint.recolor.apply());
        const newPixel=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        assert.ok(newPixel.r>oldPixel.r+20 && newPixel.b<oldPixel.b-20,'蓝色应迁移为红色');
        const afterRGB=await page.evaluate(idx=>{
          const d=__paint.state.recolorImage.data;
          return idx.map(p=>Array.from(d.subarray(p*4,p*4+3)));
        },samples.idx);
        assert.deepEqual(afterRGB,samples.preview,'preview and applied pixels agree on the same mask');
        const shift=linearLight([200,16,46])-linearLight(samples.reference);
        let interior=0;
        for(let i=0;i<afterRGB.length;i++){
          const goal=linearLight(samples.rgb[i])+shift;
          if(samples.weights[i]===255 && goal>4.5 && goal<95.5){
            interior++;
            assert.ok(Math.abs(linearLight(afterRGB[i])-goal)<=.55,'full coverage takes swatch lightness plus photo relief');
          }
        }
        assert.ok(interior>0,'the live fixture covers the drawable lightness span');
        await page.evaluate(()=>__paint.undo());
        const restored=await page.evaluate(({x,y})=>__paint.recolorPixel(x,y),probe);
        assert.deepEqual(restored,oldPixel,'撤销应恢复选择性改色');

        const rect=await page.evaluate(({x,y})=>({
          x0:Math.max(0,x-80),y0:Math.max(0,y-80),
          x1:Math.min(__paint.state.W-1,x+80),y1:Math.min(__paint.state.H-1,y+80)
        }),probe);
        const restricted=await page.evaluate(async ({x,y,x0,y0,x1,y1})=>{
          __paint.selectRect(x0,y0,x1,y1);
          await __paint.recolor.setRestrict(true);
          await __paint.recolor.setTolerance(26);
          await __paint.recolor.sample(x,y);
          return __paint.recolor.state();
        },Object.assign({x:probe.x,y:probe.y},rect));
        assert.ok(restricted.count>0,'Restrict To Region 应保留选区内取色点');
        assert.ok(restricted.previewCount>0,'区域限制后应刷新试色');
        await page.locator('#recolorShowMask').click();
        assert.equal(await page.evaluate(()=>__paint.recolor.state().overlayVisible),true,'区域限制后仍可查看范围');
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


