const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const C = global.ColorRangeRecolor;
const pixels = a => new Uint8ClampedArray(a.flatMap(c=>[...c,255]));
const W=21,H=21, data=pixels(Array.from({length:W*H},()=>[30,70,200]));
// Closed neutral cavity with a red decal and black panel line; all are protected.
for(let y=5;y<16;y++) for(let x=5;x<16;x++) data.set([128,128,128,255],(y*W+x)*4);
data.set([220,20,30,255],(10*W+10)*4);
data.set([8,8,8,255],(10*W+11)*4);
const mask=C.buildColorRangeMask(data,W,H,{target:'#1e46c8',tolerance:24,coverage:100});
assert.equal(mask.weights[10*W+10],0,'hole fill must preserve a foreign decal');
assert.equal(mask.weights[10*W+11],0,'density fill must preserve black panel lines');
const region=new Uint8Array(W*H);for(let y=3;y<18;y++)for(let x=3;x<10;x++)region[y*W+x]=1;
const restricted=C.buildColorRangeMask(data,W,H,{target:'#1e46c8',tolerance:24,coverage:100,restrict:true,regionMask:region});
assert.ok(restricted.weights.every((w,p)=>!w||region[p]));
// Tiny weights must approach the original, without an intermediate hue fringe.
const src=pixels([[30,70,200],[128,128,128],[230,230,230],[15,15,15],[245,244,243]]);
const out=new Uint8ClampedArray(src);C.selectiveColorTransfer(src,5,1,new Uint8Array([1,0,255,255,255]),'#1e46c8','#c8102e',{out,mode:"color-filter"});
assert.ok(Math.max(...[0,1,2].map(i=>Math.abs(out[i]-src[i])))<=2,'near-zero feather weight must not create a color fringe');
assert.deepEqual(out.slice(4,8),src.slice(4,8));
const linear=Array.from({length:256},(_,i)=>i<=10?i/3294.6:((i/255+.055)/1.055)**2.4);
const lightness=(d,k)=>{
 const y=.2126*linear[d[k]]+.7152*linear[d[k+1]]+.0722*linear[d[k+2]];
 return y>(6/29)**3?116*Math.cbrt(y)-16:y*(29/3)**3;
};
let maxError=0;
for(const replacement of ['#c8102e','#21cf50','#3050df']){
 const d=pixels(Array.from({length:256},(_,i)=>[i,i, i]));
 const original=new Uint8ClampedArray(d); C.selectiveColorTransfer(d,256,1,new Uint8Array(256).fill(255),"#e6e6e6",replacement,{mode:"color-filter"});
 for(let i=0;i<256;i++){maxError=Math.max(maxError,Math.abs(lightness(d,i*4)-lightness(original,i*4)));assert.ok(Math.abs(lightness(d,i*4)-lightness(original,i*4))<=.55);if(i)assert.ok(lightness(d,i*4)>=lightness(d,(i-1)*4));assert.equal(d[i*4+3],255);}
}
const protectedData=new Uint8ClampedArray([20,50,200,7,20,50,200,128,20,50,200,255]);
const protectedBefore=new Uint8ClampedArray(protectedData);C.selectiveColorTransfer(protectedData,3,1,new Uint8Array([255,255,0]),'#1432c8','#c8102e');
assert.deepEqual(protectedData.slice(0,4),protectedBefore.slice(0,4));assert.deepEqual(protectedData.slice(8),protectedBefore.slice(8));assert.equal(protectedData[7],128);
console.log('Recolor quality PASS: mixed cavity, black lines, region boundary, feather continuity, protected bytes, alpha, 768 neutral gradient pixels; max L* error='+maxError.toFixed(3));

// Exact tiny armor survives the UI's no-area-filter policy; explicit cleanup remains available.
const tiny=pixels(Array.from({length:81},()=>[10,10,10]));for(let x=3;x<7;x++)tiny.set([30,70,200,255],(4*9+x)*4);
assert.equal(C.buildColorRangeMask(tiny,9,9,{target:'#1e46c8',tolerance:24,coverage:0,minComponent:32}).count,0);
assert.equal(C.buildColorRangeMask(tiny,9,9,{target:'#1e46c8',tolerance:24,coverage:100,minComponent:0}).count,4);
const twins=pixels([[30,70,200],[30,70,200]]);
assert.equal(C.buildColorRangeMask(twins,2,1,{target:'#1e46c8',coverage:100,restrict:true,regionMask:new Uint8Array([1,0])}).count,1);
for(const channels of [[1,.25,.2],[.2,.4,1],[.2,1,.3]]){
 const d=pixels(Array.from({length:256},(_,i)=>channels.map(v=>Math.round(v*i))));const original=new Uint8ClampedArray(d);C.selectiveColorTransfer(d,256,1,new Uint8Array(256).fill(255),'#1e46c8','#c8102e',{mode:"color-filter"});for(let i=0;i<256;i++){assert.ok(Math.abs(lightness(d,i*4)-lightness(original,i*4))<=.55);if(i)assert.ok(lightness(d,i*4)>=lightness(d,(i-1)*4)-.55);}
}
console.log('Tiny armor, identical RGB spatial restriction, 768 chromatic gradient pixels PASS');
