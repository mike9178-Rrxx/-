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
  const tinted=source.slice();
  selectiveColorTransfer(tinted,256,1,new Uint8Array(256).fill(255),target,swatch,{mode:'color-filter'});
  const coat=Buffer.from(swatch.slice(1),'hex');
  assert.ok(coat.every((v,c)=>Math.abs(v-tinted[170*4+c])<=1),'the directly lit reference matches the swatch');
  for (const weight of [0,28,128,217,255]) {
    const output=source.slice();
    selectiveColorTransfer(output,256,1,new Uint8Array(256).fill(weight),target,swatch,
      {mode:'color-filter'});
    if (!weight) assert.deepEqual(output,source);
    for (let p=0;p<256;p++) {
      const error=Math.abs(light(output,p)-L(Y(source,p*4)+(Y(tinted,p*4)-Y(source,p*4))*weight/255));
      worst=Math.max(worst,error);
      assert.ok(error<.7,'linear-light error '+error+' at '+p+', coverage '+weight);
      if (p && light(source,p)-light(source,p-1)>.7) assert.ok(light(output,p)>=light(output,p-1)-.25);
    }
    if(weight===255) assert.notDeepEqual(output,source);
  }
}
console.log('Filter shade, highlight, full and soft weights PASS; worst L* error',worst.toFixed(3));
