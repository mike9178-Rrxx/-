'use strict';

const assert=require('node:assert/strict');
require('../js/color-range-recolor.js');

// The filter keeps relative light around the picked surface but uses the same swatch hue on each selected paint.
const src=Uint8ClampedArray.from([140,0,0,255, 0,90,0,255, 140,0,0,137, 12,14,16,0, 30,33,44,255]);
const mask=Uint8Array.of(255,255,97,255,0);
const linear=c=>c<10.315 ? c/3294.6 : ((c/255+.055)/1.055)**2.4;
const Y=(data,k)=>.2126*linear(data[k])+.7152*linear(data[k+1])+.0722*linear(data[k+2]);
const primary=(v,k)=>[0,1,2].reduce((best,c)=>v[k+c]>v[k+best]?c:best);
const results=[];
for(const [picked,anchor] of [['#8C0000',0],['#005A00',4]]) {
  const out=src.slice();
  ColorRangeRecolor.selectiveColorTransfer(src,mask.length,1,mask,picked,'#000080',
    {mode:'color-filter',out});
  assert.deepEqual([primary(out,0),primary(out,4)],[2,2],'every selected hue maps to the same swatch');
  assert.ok(out[8]>0 && out[8]<src[8] && (out[9]>0 || out[10]>0),'fractional coverage retains a source contribution');
  assert.ok(Math.abs(Y(out,anchor)-Y(Uint8Array.of(0,0,128),0))<.002,'picked surface matches the swatch light');
  for(let k=0;k<out.length;k+=4) {
    assert.equal(out[k+3],src[k+3]);
  }
  assert.deepEqual(out.subarray(12),src.subarray(12),'transparent and unselected samples');
  results.push(out);
}
assert.notDeepEqual(...results, 'changing the sampled lightness moves the common anchor, not the swatch hue');
