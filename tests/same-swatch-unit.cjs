const assert = require('node:assert/strict');
const path = require('node:path');
const args = require.main === module ? process.argv.slice(2) : [];
const baseline = args.find(arg=>!arg.startsWith('--'));
require(baseline ? path.resolve(baseline) : '../js/color-range-recolor.js');
const C = globalThis.ColorRangeRecolor;

// A painted panel photographed in shade, with a real bevel, a glint and a
// differently pigmented insert. The editable border is coverage, not exposure.
const W = 112, H = 44, N = W * H;
const original = new Uint8ClampedArray(N * 4);
const panel = new Uint8Array(N);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const p = y * W + x;
  let rgb = [29, 25, 23];
  if (x >= 4 && x < W - 4 && y >= 5 && y < H - 5) {
    const shade = Math.min(203, 44 + (x - 4) * 2);
    const level = shade - (y >= 28 ? 37 : 0) + (y === 11 && x > 75 ? 24 : 0);
    rgb = [level - 5, level, level + 6];
    panel[p] = y === 5 ? 116 : 255;
    if (x >= 79 && x < 86 && y > 16 && y < 24) { rgb = [151, 46, 28]; panel[p] = 0; }
  }
  original.set([...rgb, 255], 4 * p);
}
const left = panel.map((w, p) => p % W <= 65 ? w : 0);
const right = panel.map((w, p) => p % W >= 46 ? w : 0);
const singleFace = panel.map(w => w ? 1 : 0);
const divided = panel.map((w,p) => w ? (p % W < 56 ? 1 : 2) : 0);
const rgb = (data, x, y) => [...data.subarray((y*W+x)*4, (y*W+x)*4+3)];

async function stroke(mask, owners, swatch, out) {
  const refs = await C.buildPaintReferencesAsync(original, W, H, mask, {
    faceIds: owners, completeOwnership: true, referenceSpace: 'photo'
  });
  C.selectiveColorTransfer(out, W, H, mask, '#a8adb3', swatch, {
    mode: 'paint', originalData: original, paintReferences: refs, coverage: 70
  });
  return refs;
}

async function tabletop(body, table, swatch) {
  const width=800, height=360, data=new Uint8ClampedArray(width*height*4), mask=new Uint8Array(width*height);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const p=y*width+x;
    const onPanel=x>=240 && x<550 && y>=85 && y<275;
    let fraction=onPanel?1:0;
    // A narrow, smooth cast/reflected band meets the base without a sharp
    // derivative. It provides a path from the table to an otherwise clear part.
    if(y>=172 && y<182 && x>=150 && x<240) fraction=(x-150)/90;
    if(onPanel) mask[p]=255;
    data.set([...body.map((v,c)=>v*fraction+table[c]*(1-fraction)),255],4*p);
  }
  const refs=await C.buildPaintReferencesAsync(data,width,height,mask,{referenceSpace:'photo'});
  const out=data.slice(), p=165*width+316;
  const picked={r:body[0],g:body[1],b:body[2]};
  C.selectiveColorTransfer(out,width,height,mask,picked,swatch,{mode:'paint',originalData:data,paintReferences:refs});
  const rgb=[...out.subarray(4*p,4*p+3)];
  const target=[swatch.r,swatch.g,swatch.b];
  console.log('Diffuse paint with a narrow ambient connection',rgb,'reference',refs[p]/256);
  assert.ok(rgb.every((v,i)=>Math.abs(v-target[i])<=2),'a narrow ambient connection cannot recalibrate the broad diffuse paint to the table');
}

(async () => {
  for (const swatch of ['#699174', '#C5CBD5', '#9447AF']) {
    const whole = original.slice(), shift = original.slice(), forward = original.slice(), reverse = original.slice();
    const refs = await stroke(panel, singleFace, swatch, whole);
    await stroke(panel, divided, swatch, shift);
    await stroke(left, singleFace, swatch, forward);
    const beforeSecond = forward.slice();
    const later = await stroke(right, singleFace, swatch, forward);
    await stroke(right, singleFace, swatch, reverse);
    await stroke(left, singleFace, swatch, reverse);
    if (args.includes('--images') && swatch==='#699174') {
      const fs=require('node:fs'), {PNG}=require('playwright-core/lib/utilsBundle');
      const dir=path.join(__dirname,'same-swatch-results','synthetic');
      fs.mkdirSync(dir,{recursive:true});
      const phase=baseline?'before':'after';
      for (const [file,data] of [['original',original],[phase+'-whole',whole],[phase+'-split',forward]])
        fs.writeFileSync(path.join(dir,file+'.png'),PNG.sync.write({width:W,height:H,data:Buffer.from(data)}));
    }
    let shiftDiff = 0, forwardDiff = 0, reverseDiff = 0, overlapDiff = 0, outside = 0;
    for (let p = 0; p < N; p++) {
      const different = (a,b) => [0,1,2,3].some(c => a[4*p+c] !== b[4*p+c]);
      shiftDiff += different(whole, shift); forwardDiff += different(whole, forward);
      reverseDiff += different(whole, reverse); overlapDiff += !!(left[p] && right[p] && different(beforeSecond, forward));
      outside += !panel[p] && different(original, forward);
    }
    const sample = 18 * W + 60;
    console.log(swatch, {shiftDiff,forwardDiff,reverseDiff,overlapDiff,outside,
      referenceWhole:refs[sample]/256, referenceLast:later[sample]/256, whole:rgb(whole,60,18), split:rgb(forward,60,18)});
    assert.deepEqual([shiftDiff,forwardDiff,reverseDiff,overlapDiff,outside],[0,0,0,0,0],
      'changing pick ownership or stroke order must not change the same original pixels at equal coverage');
    const channel = (x,y) => whole[4*(y*W+x)+1];
    console.log('G specular, lit flank, fold light, fold shadow, deep shade',
      [[83,11],[83,13],[70,20],[70,30],[12,30]].map(([x,y])=>[channel(x,y),refs[y*W+x]/256]));
    assert.ok(channel(83,11)>channel(83,13) && channel(70,20)>channel(70,30) && channel(70,30)>channel(12,30),
      'the highlight, real fold and deep shadow retain their order');
    for(let x=9; x<78; x++) {
      const delta=channel(x+1,15)-channel(x,15);
      assert.ok(delta>=0 && delta<=5,'new seam on the diffuse ramp at '+x+' (delta '+delta+')');
    }
  }
  // Opaque geometry can fit between all four chart samples in a transparent PNG.
  const width=520, height=48, thin=new Uint8ClampedArray(width*height*4), selected=new Uint8Array(width*height);
  const p=19*width+19;
  thin.set([104,121,132,255],p*4); selected[p]=255;
  const refs=await C.buildPaintReferencesAsync(thin,width,height,selected,{referenceSpace:'photo'});
  C.selectiveColorTransfer(thin,width,height,selected,'#687984','#699174',{mode:'paint',paintReferences:refs});
  assert.deepEqual([...thin.subarray(p*4,p*4+4)],[105,145,116,255]);
  const separate=original.slice(), joined=panel.map(()=>255);
  for (let i=0;i<N;i++) separate.set(i%W<56 ? [35,38,42,255] : [171,175,180,255],i*4);
  const materials=await C.buildPaintReferencesAsync(separate,W,H,joined,{referenceSpace:'photo'});
  assert.ok(materials[20]/256 < 42 && materials[90]/256 > 168,'adjacent visibly different primers retain independent diffuse levels');
  const limit=left.map((w,i)=>w && i%W<28 ? 255 : 0);
  const restricted=await C.buildPaintReferencesAsync(original,W,H,limit,{referenceSpace:'photo',regionMask:limit});
  const measured=await C.buildPaintReferencesAsync(original,W,H,limit,{referenceSpace:'photo'});
  assert.ok(restricted[18*W+22] < measured[18*W+22], 'an explicit user boundary limits the source used for exposure');
  let cancelled=false;
  const pending=C.buildPaintReferencesAsync(separate,W,H,joined,{referenceSpace:'photo',isCancelled:()=>cancelled});
  cancelled=true;
  assert.equal(await pending,null,'an interrupted exposure measurement cannot publish a partial reference field');
  await tabletop([62,65,69],[229,230,232],{r:227,g:223,b:202});
  await tabletop([197,12,11],[12,9,11],{r:145,g:145,b:145});
})().catch(error => { console.error(error); process.exitCode=1; });
