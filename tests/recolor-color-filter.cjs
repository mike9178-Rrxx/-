'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { resolve } = require('node:path');
const lab = runInNewContext(readFileSync(resolve(__dirname,'../js/paint-match.js'),'utf8').replace('return { search, nearest };','return { lab };') + '\nPaintMatch.lab;');
const asLab = rgb => lab('#'+rgb.slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join(''));
const linear = Array.from({length: 256}, (_, n) => {
  const c = n / 255;
  return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
});
const encode = v => Math.round(255*(v<=.0031308 ? v*12.92 : 1.055*v**(1/2.4)-.055));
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
const rgb = n => [n >> 16, n >> 8 & 255, n & 255];

function verify(file) {
  delete global.ColorRangeRecolor;
  require(file);
  const kernel = global.ColorRangeRecolor;
  const run = (target, options = {}, src = source, weights = mask, reference = 0x848484) => {
    const out = options.patchBounds ?
      new Uint8ClampedArray((options.patchBounds.x1-options.patchBounds.x0+1)*(options.patchBounds.y1-options.patchBounds.y0+1)*4) : src.slice();
    const result = kernel.selectiveColorTransfer(src,W,H,weights,reference,target,{mode:'color-filter',originalData:source,out,...options});
    return {out,result};
  };
  const snapshot=source.slice();
  let maxEdgeError=0, maxAnchor=0, tested=0;
  const fullMask = new Uint8Array(mask.length).fill(255);
  for (const target of [0x7a443c, 0x15068f, 0x4fca21, 0x0000ff, 0xff0000, 0xf1eee9, 0x222222]) {
    const {out,result}=run(target,{collect:true});
    assert.deepEqual(pixel(out,3*W),pixel(source,3*W),'zero mask does not write');
    assert.deepEqual(pixel(out,3*W+40),pixel(source,3*W+40),'near transparent pixel does not write');
    assert.equal(result.idx.length,result.count);
    for(let i=0;i<result.count;i++) {
      assert.equal(result.old[i],packed(source,result.idx[i]));
      assert.equal(result.new[i],packed(out,result.idx[i]));
    }
    const full = run(target,{},source,fullMask).out;
    const swatch = rgb(target), paintedReference = pixel(out,132);
    const anchorError = Math.abs(asLab(swatch)[0]-asLab(paintedReference)[0]);
    maxAnchor = Math.max(maxAnchor,anchorError);
    assert.ok(anchorError<.35,'the sampled surface takes on the target L*');
    assert.ok(swatch.every((v,c)=>Math.abs(v-paintedReference[c])<=1),'the sampled surface matches the swatch RGB');
    for(let p=0;p<mask.length;p++) {
      const k = p*4, w = source[k+3]<8 ? 0 : mask[p]/255;
      assert.equal(out[k+3],source[k+3]);
      if(w === 0 || w === 1) continue;
      tested++;
      for(let c=0;c<3;c++) {
        const error = Math.abs(linear[out[k+c]]-average(linear[source[k+c]],linear[full[k+c]],w));
        maxEdgeError = Math.max(maxEdgeError,error);
        const quantized = encode(average(linear[source[k+c]],linear[full[k+c]],w));
        assert.ok(Math.abs(out[k+c]-quantized)<=1,'ordinary partial coverage stays in linear light within rounding');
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
  const paint = { mode: "paint", referenceSpace: "photo", paintShape: true, paintFinish: true };
  const defaults = [run(swatch).out, run(swatch, paint).out];
  assert.deepEqual(run(swatch, { filterExposure: 0 }).out, defaults[0], "default and explicit zero use the same new anchor");
  assert.deepEqual(run(swatch, {...paint, filterExposure: -40}).out, defaults[1], "paint ignores the filter setting");
  const reference = 0x848484;
  for (const exposure of [-60,-40,40,60]) {
    const options = {filterExposure:exposure};
    const scaled = run(swatch,options,source,mask,reference).out;
    const full = run(swatch,options,source,fullMask,reference).out;
    for(let p=0;p<mask.length;p++) {
      const k=p*4, amount=source[k+3]<8?0:mask[p]/255;
      if(amount>=1) continue;
      for(let c=0;c<3;c++){
        const expected=encode(average(linear[source[k+c]],linear[full[k+c]],amount));
        assert.ok(Math.abs(expected-scaled[k+c])<=1,'nonzero exposure mixes in linear light, within rounding');
      }
    }
    const tile=run(swatch,{...options,patchBounds:{x0:160,x1:182,y0:0,y1:2}},source,mask,reference).out;
    for(let y=0;y<3;y++)for(let x=160;x<=182;x++)assert.deepEqual(pixel(tile,y*23+x-160),pixel(scaled,y*W+x));
    assert.deepEqual(run(swatch,{...options,rendered:scaled},source,mask,reference).out,scaled);
  }
  assert.deepEqual(run(swatch,{filterExposure:-90}).out,run(swatch,{filterExposure:-60}).out);
  assert.deepEqual(run(swatch,{filterExposure:90}).out,run(swatch,{filterExposure:60}).out);
  assert.deepEqual(source,snapshot);
  const {out}=run(0x7a443c);
  console.log(file + ' filter coverage ' + JSON.stringify({tested,maxAnchor,maxEdgeError}));
  return out;
}

assert.deepEqual(verify('../js/color-range-recolor.js'),verify('../js/desktop/color-range-recolor.js'));