'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { resolve } = require('node:path');
const lab = runInNewContext(readFileSync(resolve(__dirname,'../js/paint-match.js'),'utf8').replace('return { search, nearest };','return { lab };') + '\nPaintMatch.lab;');
const asLab = rgb => lab('#'+rgb.slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join(''));
const colorChroma = ([l,a,b]) => Math.hypot(a,b);
const colorAngle = ([l,a,b]) => (Math.atan2(b,a)*180/Math.PI+360)%360;
const cieLight = v => v>.00885645167903563 ? 116*Math.cbrt(v)-16 : v*903.2962962962963;
const cieY = l => l>8 ? ((l+16)/116)**3 : l/903.2962962962963;
const clipLight = l => Math.max(0,Math.min(100,l));
const linear = Array.from({length: 256}, (_, n) => {
  const c = n / 255;
  return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
});
const Y = (d, k) => .2126 * linear[d[k]] + .7152 * linear[d[k + 1]] + .0722 * linear[d[k + 2]];
const W = 256, H = 4;
const source = new Uint8ClampedArray(W * H * 4), mask = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const p = y * W + x, k = p * 4;
  source.set(y < 2 ? [x, x, x, 255] : [(x + 64) % 256, x, 255 - x, y === 3 && x === 40 ? 4 : 181], k);
  mask[p] = y === 1 ? 128 : y === 3 ? x % 256 : 255;
}
const pixel = (d, p) => Array.from(d.subarray(p * 4, p * 4 + 4));
const packed = (d, p) => (d[p * 4] << 16) | (d[p * 4 + 1] << 8) | d[p * 4 + 2];
const average = (a,b,w) => a + (b-a)*w;
const saturation = ([r,g,b]) => {
  const hi = Math.max(r,g,b), lo = Math.min(r,g,b);
  return (hi-lo) / Math.min(hi+lo,510-hi-lo);
};
const hue = ([r,g,b]) => {
  const hi=Math.max(r,g,b), d=hi-Math.min(r,g,b);
  return 60*((hi===r ? (g-b)/d : hi===g ? 2+(b-r)/d : 4+(r-g)/d)+6)%360;
};
const dh = (a,b) => Math.min(Math.abs(a-b),360-Math.abs(a-b));
const rgb = n => [n >> 16, n >> 8 & 255, n & 255];

function verify(file) {
  delete global.ColorRangeRecolor;
  require(file);
  const kernel = global.ColorRangeRecolor;
  const run = (target, options = {}, src = source) => {
    const out = options.patchBounds ?
      new Uint8ClampedArray((options.patchBounds.x1-options.patchBounds.x0+1)*(options.patchBounds.y1-options.patchBounds.y0+1)*4) : src.slice();
    const result = kernel.selectiveColorTransfer(src,W,H,mask,0x929ba0,target,{mode:'color-filter',originalData:source,out,...options});
    return {out,result};
  };
  const snapshot=source.slice();
  let maxDelta=0, sumSq=0, tested=0, maxHue=0, maxSat=0;
  for (const target of [0x7a443c, 0x15068f, 0x4fca21, 0x0000ff, 0xff0000, 0xf1eee9, 0x222222]) {
    const {out,result}=run(target,{collect:true});
    assert.deepEqual(pixel(out,0),[0,0,0,255]);
    assert.deepEqual(pixel(out,255),[255,255,255,255]);
    assert.deepEqual(pixel(out,3*W),pixel(source,3*W),'zero mask does not write');
    assert.deepEqual(pixel(out,3*W+40),pixel(source,3*W+40),'near transparent pixel does not write');
    assert.equal(result.idx.length,result.count);
    for(let i=0;i<result.count;i++) {
      assert.equal(result.old[i],packed(source,result.idx[i]));
      assert.equal(result.new[i],packed(out,result.idx[i]));
    }
    for(let p=0;p<mask.length;p++) {
      const k=p*4, dy=Math.abs(Y(source,k)-Y(out,k));
      maxDelta=Math.max(maxDelta,dy); sumSq+=dy*dy; tested++;
      assert.equal(out[k+3],source[k+3]);
      assert.ok(dy<=.00446,'pre/post linear brightness differs by at most half of an 8-bit sRGB step: '+dy);
    }
    for(const x of [46,110,175,225,243]) {
      const rendered=pixel(out,x), swatch=rgb(target), sat=saturation(swatch);
      if(sat===0) {
        assert.deepEqual(rendered,[x,x,x,255],'neutral swatch removes color without changing gray');
      } else if(sat>.15) {
        const hueDelta=dh(hue(rendered),hue(swatch)), satDelta=Math.abs(saturation(rendered)-sat);
        maxHue=Math.max(maxHue,hueDelta);
        maxSat=Math.max(maxSat,satDelta);
        assert.ok(hueDelta<=4,'full selected pixels have the target hue even on gray: '+hueDelta);
        assert.ok(satDelta<=.065,'saturation follows the swatch at the fixed source luminance: '+satDelta);
        const edge=pixel(out,W+x);
        for(let i=0;i<3;i++) assert.ok(Math.abs(linear[edge[i]]-average(linear[x],linear[rendered[i]],128/255))<.005,
          'partial selection mixes in linear light');
      }
    }
    const region = new Uint8Array(mask.length); region[110] = 255;
    const restricted = run(target,{regionMask:region}).out;
    assert.deepEqual(pixel(restricted,110),pixel(out,110));
    assert.deepEqual(pixel(restricted,115),pixel(source,115),"a region exclusion still guards against filter writes");
    assert.deepEqual(run(target,{filterDetailWeight:0}).out,source,'detail stage at zero weight uses untouched source');
    const preview=run(target,{patchBounds:{x0:50,x1:80,y0:0,y1:2}}).out;
    for(let y=0;y<3;y++) for(let x=50;x<=80;x++) assert.deepEqual(pixel(preview,y*31+x-50),pixel(out,y*W+x));
    const committed = source.slice();
    for(let k=0;k<committed.length;k+=4) committed.set([22,76,43],k);
    committed[(3*W+40)*4+3] = 255;
    assert.deepEqual(run(target,{filterDetailWeight:0},committed).out,committed,"the disabled stage cannot affect an existing recolor");
    const after=run(target,{},committed).out;
    assert.deepEqual(run(target,{rendered:after},committed).out,after,"cached rendering and live rendering must agree");
    for(let p=0;p<mask.length;p++) {
      if(mask[p] && source[4*p+3]>=8) assert.deepEqual(pixel(after,p),pixel(out,p),'repaint uses the uploaded photo luminance');
      else assert.deepEqual(pixel(after,p),pixel(committed,p),'uncaptured pixels belong to the committed layer');
    }
  }
  const swatch = 0x7a443c;
  const defaults = [run(swatch).out, run(swatch, { mode: "luminance", preserveLinearY: true }).out,
    run(swatch, { mode: "paint", referenceSpace: "photo", paintShape: true, paintFinish: true }).out,
    run(swatch, { mode: "paint", referenceSpace: "photo", paintShape: true, paintFinish: true, flatShade: 50 }).out];
  const checksum = createHash("sha256"); for (const frame of defaults) checksum.update(frame);
  const hash = checksum.digest("hex");
  assert.equal(hash, '049ea7477ae8c7641ec41c2178357a24f74418bf39db878ab53ea0c8e1821138', 'four default renders match the recorded 6e285ba fixture');
  for (const [i,opts] of [{},{mode:"luminance",preserveLinearY:true},
    {mode:"paint",referenceSpace:"photo",paintShape:true,paintFinish:true},
    {mode:"paint",referenceSpace:"photo",paintShape:true,paintFinish:true,flatShade:50}].entries()) {
    assert.deepEqual(run(swatch, {...opts,filterExposure: i===0?0:-40}).out,defaults[i],
      "zero is byte-exact; the other three modes ignore the filter setting");
  }
  const L = (d,p) => asLab(pixel(d,p))[0];
  const lumaDiff = d => L(d,142)-L(d,110);
  const output = [];
  for (const exposure of [-60,-40,40,60]) {
    const scaled = run(swatch,{filterExposure:exposure}).out;
    let maxLightError=0, maxEdgeYError=0;
    for(let p=0;p<mask.length;p++) {
      const k=p*4, base=Y(source,k), amount=source[k+3]<8?0:mask[p]/255;
      const labY=cieY(clipLight(cieLight(base)+exposure));
      const expected=average(base,labY,amount);
      if(amount===1)maxLightError=Math.max(maxLightError,Math.abs(L(scaled,p)-clipLight(cieLight(base)+exposure)));
      else maxEdgeYError=Math.max(maxEdgeYError,Math.abs(Y(scaled,k)-expected));
    }
    assert.ok(maxLightError<.4,"Lab L* follows the slider (including gamut bounds) to within .4: "+maxLightError);
    assert.ok(maxEdgeYError<=.00446,"feathering remains a linear blend of original and Lab-adjusted color");
    const relief=lumaDiff(scaled), reliefError=Math.abs(relief-lumaDiff(defaults[0]));
    if(Math.abs(exposure)===40)assert.ok(reliefError<1,"unclipped groove to face L* difference remains: "+reliefError);
    assert.deepEqual(pixel(scaled,exposure>0?250:24),exposure>0?[255,255,255,255]:[0,0,0,255]);
    const tile=run(swatch,{filterExposure:exposure,patchBounds:{x0:160,x1:182,y0:0,y1:2}}).out;
    for(let y=0;y<3;y++)for(let x=160;x<=182;x++)assert.deepEqual(pixel(tile,y*23+x-160),pixel(scaled,y*W+x));
    assert.deepEqual(run(swatch,{filterExposure:exposure,rendered:scaled}).out,scaled);
    output.push({exposure,maxLightError,maxEdgeYError,relief,reliefError});
  }
  const brown=run(swatch,{filterExposure:-40}).out;
  let brownChromaDelta=0, brownHueDelta=0, brownTargetHueDelta=0;
  for(const x of [198,209,225,235,243]) {
    const prior=asLab(pixel(defaults[0],x)), next=asLab(pixel(brown,x));
    brownChromaDelta=Math.max(brownChromaDelta,Math.abs(colorChroma(next)/colorChroma(prior)-1));
    brownHueDelta=Math.max(brownHueDelta,dh(colorAngle(next),colorAngle(prior)));
    brownTargetHueDelta=Math.max(brownTargetHueDelta,dh(colorAngle(next),colorAngle(asLab(rgb(swatch)))));
  }
  assert.ok(brownChromaDelta<.10,"dark red-brown armor retains its Lab chroma: "+brownChromaDelta);
  assert.ok(brownHueDelta<5&&brownTargetHueDelta<10,"lab tone keeps the swatch color family: "+brownHueDelta+"/"+brownTargetHueDelta);
  const pastel=0xb7c7a8, pale=run(pastel).out, paleBright=run(pastel,{filterExposure:40}).out;
  let brightMaxRatio=0;
  for(const x of [86,108,126,145]){
    const before=asLab(pixel(pale,x)), after=asLab(pixel(paleBright,x));
    brightMaxRatio=Math.max(brightMaxRatio,colorChroma(after)/colorChroma(before));
    assert.ok(Math.abs(after[0]-before[0]-40)<.4);
    assert.ok(dh(colorAngle(after),colorAngle(before))<5||colorChroma(after)<3,"pastel keeps hue until it is nearly neutral");
  }
  assert.ok(brightMaxRatio<1,"bright pastel loses chroma instead of becoming neon");
  assert.deepEqual(run(swatch,{filterExposure:-90}).out,run(swatch,{filterExposure:-60}).out);
  assert.deepEqual(run(swatch,{filterExposure:90}).out,run(swatch,{filterExposure:60}).out);
  console.log(file,"filter Lab:",JSON.stringify({baselineRelief:lumaDiff(defaults[0]),output,brownChromaDelta,brownHueDelta,brownTargetHueDelta,brightMaxRatio,
    brownNearWhite:{before:pixel(defaults[0],243),after:pixel(brown,243),labBefore:asLab(pixel(defaults[0],243)),labAfter:asLab(pixel(brown,243))},
    pastelMid:{before:pixel(pale,108),after:pixel(paleBright,108),labBefore:asLab(pixel(pale,108)),labAfter:asLab(pixel(paleBright,108))}}));
  assert.deepEqual(source,snapshot);
  const {out}=run(0x7a443c);
  console.log(file+' '+JSON.stringify({tested,maxDelta,rms:Math.sqrt(sumSq/tested),maxHue,maxSat,white243:pixel(out,243)}));
  return out;
}

assert.deepEqual(verify('../js/color-range-recolor.js'),verify('../js/desktop/color-range-recolor.js'));