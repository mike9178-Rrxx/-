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
const rgb = (data, x, y) => [...data.subarray((y*W+x)*4, (y*W+x)*4+3)];

function stroke(mask, swatch, out) {
  C.selectiveColorTransfer(out, W, H, mask, '#a8adb3', swatch, {
    mode: 'color-filter', originalData: original, coverage: 70
  });
}

(async () => {
  for (const swatch of ['#699174', '#C5CBD5', '#9447AF']) {
    const whole = original.slice(), forward = original.slice(), reverse = original.slice();
    stroke(panel, swatch, whole);
    stroke(left, swatch, forward);
    const beforeSecond = forward.slice();
    stroke(right, swatch, forward);
    stroke(right, swatch, reverse);
    stroke(left, swatch, reverse);
    if (args.includes('--images') && swatch==='#699174') {
      const fs=require('node:fs'), {PNG}=require('playwright-core/lib/utilsBundle');
      const dir=path.join(__dirname,'same-swatch-results','synthetic');
      fs.mkdirSync(dir,{recursive:true});
      const phase=baseline?'before':'after';
      for (const [file,data] of [['original',original],[phase+'-whole',whole],[phase+'-split',forward]])
        fs.writeFileSync(path.join(dir,file+'.png'),PNG.sync.write({width:W,height:H,data:Buffer.from(data)}));
    }
    let forwardDiff = 0, reverseDiff = 0, overlapDiff = 0, outside = 0;
    for (let p = 0; p < N; p++) {
      const different = (a,b) => [0,1,2,3].some(c => a[4*p+c] !== b[4*p+c]);
      forwardDiff += different(whole, forward);
      reverseDiff += different(whole, reverse); overlapDiff += !!(left[p] && right[p] && different(beforeSecond, forward));
      outside += !panel[p] && different(original, forward);
    }
    console.log(swatch, {forwardDiff,reverseDiff,overlapDiff,outside,
      whole:rgb(whole,60,18), split:rgb(forward,60,18)});
    assert.deepEqual([forwardDiff,reverseDiff,overlapDiff,outside],[0,0,0,0],
      'changing stroke order must not change the same original pixels at equal coverage');
    const channel = (x,y) => whole[4*(y*W+x)+1];
    console.log('G specular, lit flank, fold light, fold shadow, deep shade',
      [[83,11],[83,13],[70,20],[70,30],[12,30]].map(([x,y])=>channel(x,y)));
    assert.ok(channel(83,11)>channel(83,13) && channel(70,20)>channel(70,30) && channel(70,30)>channel(12,30),
      'the highlight, real fold and deep shadow retain their order');
    for(let x=9; x<78; x++) {
      const delta=channel(x+1,15)-channel(x,15);
      assert.ok(delta>=0 && delta<=7,'new seam on the diffuse ramp at '+x+' (delta '+delta+')');
    }
  }
  // A single opaque selected pixel in a transparent PNG still receives the filter.
  const width=520, height=48, thin=new Uint8ClampedArray(width*height*4), selected=new Uint8Array(width*height);
  const p=19*width+19;
  thin.set([104,121,132,255],p*4); selected[p]=255;
  C.selectiveColorTransfer(thin,width,height,selected,'#687984','#699174',{mode:'color-filter'});
  assert.deepEqual([...thin.subarray(p*4,p*4+4)],[105,145,116,255]);
})().catch(error => { console.error(error); process.exitCode=1; });
