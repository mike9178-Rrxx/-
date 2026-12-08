'use strict';

const assert=require('node:assert/strict');
require('../js/color-range-recolor.js');

// Unlike a paint swatch, hue adjustment explicitly maps the sampled source hue
// to a destination. Other colours in the same selection follow that rotation.
const src=Uint8ClampedArray.from([140,0,0,255, 0,90,0,255, 140,0,0,137, 12,14,16,0, 30,33,44,255]);
const mask=Uint8Array.of(255,255,97,255,0);
const linear=c=>c<10.315 ? c/3294.6 : ((c/255+.055)/1.055)**2.4;
const Y=(data,k)=>.2126*linear(data[k])+.7152*linear(data[k+1])+.0722*linear(data[k+2]);
const primary=(v,k)=>[0,1,2].reduce((best,c)=>v[k+c]>v[k+best]?c:best);
for(const [picked,expectedChannels] of [['#8C0000',[2,0]],['#005A00',[1,2]]]) {
  const out=src.slice();
  ColorRangeRecolor.selectiveColorTransfer(src,mask.length,1,mask,picked,'#000080',
    {mode:'luminance',preserveLinearY:true,coverage:70,out});
  assert.deepEqual([primary(out,0),primary(out,4)],expectedChannels,'each hue follows the specified source-to-destination rotation');
  assert.ok(out[8]>0 && out[8]<src[8] && (out[9]>0 || out[10]>0),'fractional coverage retains a source contribution');
  for(let k=0;k<out.length;k+=4) {
    assert.ok(Math.abs(Y(src,k)-Y(out,k))<.0045,'absolute relative-luminance error');
    assert.equal(out[k+3],src[k+3]);
  }
  assert.deepEqual(out.subarray(12),src.subarray(12),'transparent and unselected samples');
  console.log(picked,'to blue',Array.from(out.subarray(0,12)));
}
