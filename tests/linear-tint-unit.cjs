const assert=require('node:assert/strict');
require('../js/color-range-recolor.js');
const {selectiveColorTransfer}=globalThis.ColorRangeRecolor;
const linear=c=>(c/=255)<=.04045?c/12.92:((c+.055)/1.055)**2.4;
const Y=(rgb,i)=>.2126*linear(rgb[i])+.7152*linear(rgb[i+1])+.0722*linear(rgb[i+2]);
const L=y=>y>(6/29)**3?116*Math.cbrt(y)-16:(29/3)**3*y;
const light=(bytes,p)=>L(Y(bytes,4*p));
const source=new Uint8ClampedArray(256*4);
let worst=0;
for (const [pigment,swatch] of [[[240,36,61],'#2988CE'],[[24,45,110],'#BDC8CA'],[[211,209,205],'#493957']]) {
  for (let p=0;p<256;p++) {
    // Successive samples cross ambient shade, directly lit pigment and a white reflection.
    const exposure=Math.min(1,p/170), specular=Math.max(0,(p-170)/85);
    source.set([...pigment.map(c=>Math.round(exposure*c+specular*(255-c))),255],4*p);
  }
  const target={r:pigment[0],g:pigment[1],b:pigment[2]};
  for (const weight of [0,28,128,217,255]) {
    const output=source.slice();
    selectiveColorTransfer(output,256,1,new Uint8Array(256).fill(weight),target,swatch,
      {mode:'luminance',preserveLinearY:true});
    if (!weight) assert.deepEqual(output,source);
    for (let p=0;p<256;p++) {
      const error=Math.abs(light(output,p)-light(source,p));
      worst=Math.max(worst,error);
      assert.ok(error<.55,'linear-light error '+error+' at '+p+', coverage '+weight);
      if (p && light(source,p)-light(source,p-1)>.7) assert.ok(light(output,p)>=light(output,p-1));
    }
    if(weight===255) assert.notDeepEqual(output,source);
  }
}
console.log('Linear tint shade, highlight, full and soft weights PASS; worst L* error',worst.toFixed(3));
