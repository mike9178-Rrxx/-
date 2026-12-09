'use strict';
const assert = require('node:assert/strict');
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
  assert.deepEqual(source,snapshot);
  const {out}=run(0x7a443c);
  console.log(file+' '+JSON.stringify({tested,maxDelta,rms:Math.sqrt(sumSq/tested),maxHue,maxSat,white243:pixel(out,243)}));
  return out;
}

assert.deepEqual(verify('../js/color-range-recolor.js'),verify('../js/desktop/color-range-recolor.js'));