'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const W = 108, H = 76, swatch = 0x234a9c;
const at = (x,y) => y*W+x;
const cast = x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
const code = y => 255 * (y <= .0031308 ? 12.92 * y : 1.055 * y ** (1/2.4) - .055);
const luma = (data,x,y) => {
  const p = 4*at(x,y);
  return code(.2126*cast(data[p]/255)+.7152*cast(data[p+1]/255)+.0722*cast(data[p+2]/255));
};
const mean = a => a.reduce((s,x)=>s+x,0)/a.length;
const sigma = a => Math.sqrt(mean(a.map(x=>(x-mean(a))**2)));
const median = a => a.sort((a,b)=>a-b)[a.length>>1];
const pixel = (out,x,y) => Array.from(out.subarray(4*at(x,y),4*at(x,y)+4));

function scene() {
  const data = new Uint8ClampedArray(W*H*4), mask = new Uint8Array(W*H);
  const refs = new Uint16Array(mask.length);
  for (let y=0;y<H;y++) for(let x=0;x<W;x++){
    const p=at(x,y), core=x>=12&&x<=93&&y>=9&&y<=65;
    let v=x<12?232:29;
    if (core) {
      v=96+1.58*(x-12)+((Math.floor(x/4)+Math.floor(y/4))%2===0?-14:14);
      if(y>=45&&y<=47) v=12+(x%3);
      if(y>=55&&y<=62&&x>=68&&x<=84) v=244;
      if(x===24&&y===30 || x===12&&y===34) v=255;
    }
    if(x===11&&y>=9&&y<=65) v=y===34?255:Math.round(232*.22+(96+(Math.floor(y/4)%2===0?-14:14))*.78);
    data.set([v,v,v,255],4*p);
    mask[p]=core?255:x===11&&y>=9&&y<=65?199:0;
    refs[p]=(y>=45&&y<=47?160:170)*256;
  }
  return { data, mask, refs };
}
function render(kernel, scene, extra={}, output) {
  const { data, mask, refs }=scene;
  const out=output||data.slice();
  kernel.selectiveColorTransfer(data,W,H,{weights:mask,surfaceWeights:mask},0xaaaaaa,swatch,
    {out,originalData:data,paintReferences:refs,paintReferenceY:170,mode:'paint',
      referenceSpace:'photo',paintFinish:true,...extra});
  return out;
}
function verify(kernel,label) {
  const input=scene(), maskBefore=input.mask.slice();
  const old=render(kernel,input), finish=render(kernel,input,{paintShape:true});
  const flat=render(kernel,input,{paintShape:true,flatShade:32});
  function patchSpread(out) {
    const residual=[];
    for(let x=24;x<56;x++) {
      const column=[];
      for(let y=13;y<37;y++) if(Math.abs(x-24)>=2||Math.abs(y-30)>=2) column.push(luma(out,x,y));
      const center=mean(column);
      residual.push(...column.map(v=>v-center));
    }
    return sigma(residual);
  }
  const levels=[old,finish,flat].map(out=>({
    mottling:patchSpread(out),
    point:luma(out,24,30), mid:median([luma(out,21,30),luma(out,26,30),luma(out,24,27),luma(out,24,33)]),
    low:mean(Array.from({length:13},(_,i)=>luma(out,22,i+13))),
    high:mean(Array.from({length:13},(_,i)=>luma(out,85,i+13))),
    recess:luma(out,71,46), brightFace:luma(out,75,58),
    edge:luma(out,11,34), edgeMid:median([31,32,33,35,36,37].map(y=>luma(out,11,y))),
  }));
  console.log(label,JSON.stringify(levels.map(o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,+v.toFixed(2)])))));
  const [base,next,weak]=levels;
  assert.ok(next.mottling<base.mottling*.6,'medium-scale mottling is reduced, not only one-pixel noise');
  assert.ok(base.point-next.point>=50&&Math.abs(next.point-next.mid)<=12,'isolated white highlight is pulled back to nearby paint');
  assert.ok(next.high-next.low>=30,'large tonal ramp keeps its direction and at least 30 code values');
  assert.ok(next.high-next.recess>=40,'deep groove is not lifted into the face');
  assert.ok(Math.abs(next.edge-next.edgeMid)<=15,'edge highlight is removed without turning into a dark notch');
  assert.ok(next.brightFace>next.high+6,'retain a coherent broad specular face');
  assert.ok(weak.mottling<=next.mottling&&weak.high-weak.low>=7&&weak.high-weak.low<next.high-next.low,
    'flat paint retains a weaker nonzero structural gradient');
  const flatZero=render(kernel,input,{paintShape:true,flatShade:0});
  for(const [x,y] of [[57,25],[71,46]]) assert.deepEqual(pixel(flatZero,x,y),[35,74,156,255],'0% gives the exact swatch');
  assert.deepEqual(input.mask,maskBefore,'finish must not mutate selection');
  for(let y=0;y<H;y++)for(let x=0;x<W;x++)if(!input.mask[at(x,y)])
    for(const out of [finish,flat]) assert.deepEqual(pixel(out,x,y),pixel(input.data,x,y),'never write outside selection');
  for(const flatShade of [null,32]) {
    const box={x0:10,x1:49,y0:27,y1:35}, stride=box.x1-box.x0+1;
    const tile=new Uint8ClampedArray(stride*(box.y1-box.y0+1)*4);
    render(kernel,input,{paintShape:true,flatShade,patchBounds:box},tile);
    for(let y=box.y0;y<=box.y1;y++)for(let x=box.x0;x<=box.x1;x++) {
      const j=4*((y-box.y0)*stride+x-box.x0);
      assert.deepEqual(pixel(flatShade==null?finish:flat,x,y),Array.from(tile.slice(j,j+4)),'tiles use the same original neighborhood');
    }
  }
  return [finish,flat];
}
assert.deepEqual(...['../js/color-range-recolor.js','../js/desktop/color-range-recolor.js'].map(file=>{
  require(resolve(__dirname,file)); return verify(globalThis.ColorRangeRecolor,file);
}));
