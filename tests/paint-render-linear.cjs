'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const decode = v => v / 255 <= .04045 ? v / (255 * 12.92) : ((v / 255 + .055) / 1.055) ** 2.4;
const encode = v => Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055));
const Y = ([r,g,b]) => .2126 * decode(r) + .7152 * decode(g) + .0722 * decode(b);
const blend = (a,b,t) => a.map((v,c) => encode(decode(v) + t * (decode(b[c]) - decode(v))));
const rgb = (buffer,p) => Array.from(buffer.subarray(4*p, 4*p+3));
const h58 = 0xa8a221, blue = 0x101354;
const root = process.argv[2] || path.join(__dirname, '..');

function fixture(w,h,at) {
  const data = new Uint8ClampedArray(w*h*4), weights = new Uint8Array(w*h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [color, weight] = at(x,y), p = y*w+x;
    data.set([...color,255], 4*p);
    weights[p] = weight;
  }
  return {w,h,data,weights};
}
function paint(api, source, target, swatch, options = {}, selection = {}, base = source.data) {
  const out = base.slice();
  api.selectiveColorTransfer(base,source.w,source.h,{weights:source.weights,surfaceWeights:source.weights,...selection},
    target,swatch,{mode:'paint',paintFinish:true,paintShape:true,originalData:source.data,
      referenceSpace:'photo',out,...options});
  return out;
}

function brushEdges(api, correction) {
  const yellow = [232,182,46], weights = [191,64];
  const rows = [];
  for (const background of [[134,131,127],[27,31,35]]) {
    const plate = fixture(25,13,(x) => [x < 18 ? yellow : background,
      x < 16 ? 255 : x < 18 ? weights[x-16] : 0]);
    const prior = plate.data.slice();
    for (let p=0;p<plate.weights.length;p++) if (p%plate.w>=16) prior.set(background,p*4);
    const automaticWeights = plate.weights.map(w => w===255 ? 255 : 0);
    const full = paint(api,plate,0xe8b62e,blue,{}, {weights:plate.weights.map(w => w ? 255 : 0)},prior);
    const auto = paint(api,plate,0xe8b62e,blue);
    const actual = paint(api,plate,0xe8b62e,blue,{}, {automaticWeights},prior);
    const y=6, changed=plate.weights.slice();
    const session={W:plate.w,H:plate.h,original:plate.data,before:prior,applied:full,target:0xe8b62e,
      replacement:blue,mode:'paint',paintFinish:true,paintShape:true,fixedLightReference:true,
      appliedWeights:plate.weights.map(w=>w?255:0)};
    const patch=correction.renderPatch(session,{x0:16,y0:y,x1:17,y1:y},
      p=>changed[p],()=>255,{erase:true});
    for(let j=0;j<2;j++){
      const p=y*plate.w+16+j, expected=blend(background,rgb(full,p),weights[j]/255);
      rows.push({background,weight:weights[j],expected,actual:rgb(actual,p),erase:rgb(patch.pixels,j),
        auto:rgb(auto,p),autoExpected:blend(yellow,rgb(full,p),weights[j]/255)});
    }
    assert.deepEqual(rgb(actual,y*plate.w+18),background);
    // An optical edge already contains the camera background. Only replace the
    // partial foreground; applying brush alpha again would leave a colored rim.
    const matte=fixture(25,13,x=>{const w=x<16?255:x<18?weights[x-16]:0;
      return [yellow.map((v,c)=>Math.round(background[c]+w/255*(v-background[c]))),w];});
    const image=paint(api,matte,0xe8b62e,blue);
    for(let j=0;j<2;j++){
      const f=weights[j]/255,p=y*plate.w+16+j;
      const expected=blend(background,rgb(full,p),f);
      assert.ok(rgb(image,p).every((v,c)=>Math.abs(v-expected[c])<=1),'verified optical edge keeps its old matte and mixes the two layers in linear light');
    }
  }
  return rows;
}
function ramp(api,swatch) {
  const levels=Array.from({length:193},(_,i)=>28+i), ref=194;
  const f=fixture(258,19,x=>{const v=Math.min(255,x);return [[v,v,v],255];});
  const out=paint(api,f,0xc2c2c2,swatch,{paintReferenceY:ref});
  const lit=Y(rgb(out,9*f.w+ref));
  return levels.map(x=>{
    const input=decode(x)/decode(ref), actual=Y(rgb(out,9*f.w+x))/lit;
    return {x,input,actual,error:Math.abs(actual/input-1),rgb:rgb(out,9*f.w+x)};
  });
}

function rim(api, highlight, lowReference) {
  const f=fixture(17,13,x=>{const v=x<5?16:x===5?86:highlight && x<=7?246:126;
    return [[v,v,v],x<5?0:255];});
  const references=Uint16Array.from(f.weights,(_,p)=>{
    const x=p%f.w;return 256*(x<=5 || lowReference?86:highlight && x<=7?246:126);
  });
  // This compatibility path is still used by saved finish settings without shape.
  return rgb(paint(api,f,0x565656,blue,{paintShape:false,paintReferences:references,paintReferenceY:86}),6*f.w+5);
}


function repeatedBrush(api) {
  const color=[232,182,46], f=fixture(17,13,()=>[color,160]);
  const n=f.weights.length, p=6*f.w+8;
  const automaticWeights=new Uint8Array(n);
  const apply=(base,weight,old=0)=>paint(api,f,0xe8b62e,blue,{
    paintCoats:new Uint32Array(n).fill(old*0x1000000+blue),
    materialWeights:new Uint8Array(n).fill(old)
  },{weights:new Uint8Array(n).fill(weight),automaticWeights},base);
  const first=apply(f.data,64), direct=apply(f.data,160);
  const more=apply(first,160,64), again=apply(more,160,160);
  assert.deepEqual(more,direct,'split coverage on the original is evaluated once');
  assert.deepEqual(again,direct,'repeating the same coverage must be stable');
  const full=rgb(apply(f.data,255),p);
  const oldRGB=color.map((v,i)=>Math.round(v+64/255*(full[i]-v)));
  const oldLayer=f.data.slice();
  for(let i=0;i<n;i++) oldLayer.set(oldRGB,4*i);
  assert.deepEqual(apply(oldLayer,160,64),direct,'compatibility with the previous direct coat');
}

function nearBlackGroove(api) {
  const field=fixture(46,34,(x,y)=>{
    const v=y===16?4:194;
    return [[v,v,v],255];
  });
  const mapped=paint(api,field,0xc2c2c2,h58,{paintReferenceY:194});
  const p=16*field.w+23, lit=p+field.w;
  return {rgb:rgb(mapped,p),input:Y(rgb(field.data,p))/Y(rgb(field.data,lit)),
    actual:Y(rgb(mapped,p))/Y(rgb(mapped,lit))};
}

for(const name of ['js/color-range-recolor.js','js/desktop/color-range-recolor.js']){
  require(path.resolve(root,name));require(path.resolve(root,'js/recolor-correction.js'));
  const api=globalThis.ColorRangeRecolor;
  const edges=brushEdges(api,globalThis.PhotoRecolorCorrection);
  const ramps=[h58,0xded9b2,blue].map(swatch=>({swatch:swatch.toString(16),samples:ramp(api,swatch)}));
  const reflect=rim(api,true,false), diffuse=rim(api,false,false), own=rim(api,true,true);
  const groove=nearBlackGroove(api);
  console.log(name, JSON.stringify({edges,ramps:ramps.map(({swatch,samples})=>({
    swatch, max:samples.reduce((a,b)=>a.error>b.error?a:b),
    samples:samples.filter(s=>[47,72,112,152,194,211].includes(s.x))
  })),groove,reflect,diffuse,own}));
  for(const {expected,actual,erase,auto,autoExpected} of edges){
    assert.deepEqual(actual,expected); assert.deepEqual(erase,expected); assert.deepEqual(auto,autoExpected);
  }
  for (const {swatch,samples} of ramps) {
    for (const s of samples) {
      if (swatch === blue.toString(16) && s.x < 194) {
        // At very low output, one sRGB code can exceed 5% of luminance.
        // Check every channel against independent rounding of the ideal tint.
        assert.deepEqual(s.rgb,[16,19,84].map(v=>encode(decode(v)*s.input)));
      } else assert.ok(s.error<.05,swatch+' ratio at '+s.x+' differs by '+s.error);
    }
  }
  repeatedBrush(api);
  assert.ok(groove.actual<.01 && groove.actual>0,'the near-black engraved line remains dark');
  assert.deepEqual(reflect,diffuse);
  assert.ok(Y(diffuse)<Y(own)*.85,'a genuine dark rim still uses diffuse paint evidence');
}
