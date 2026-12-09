'use strict';
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

const W=144, H=82, swatch=0xa8a221;
const at=(x,y)=>y*W+x;
const linear=n=>n<=.04045 ? n/12.92 : ((n+.055)/1.055)**2.4;
const luma=([r,g,b])=>{
  const Y=.2126*linear(r/255)+.7152*linear(g/255)+.0722*linear(b/255);
  return 255*(Y<=.0031308 ? Y*12.92 : 1.055*Y**(1/2.4)-.055);
};
const point=(out,x,y)=>Array.from(out.subarray(4*at(x,y),4*at(x,y)+3));
const tone=(out,x,y)=>luma(point(out,x,y));
const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
const sigma=a=>{const m=mean(a);return Math.sqrt(mean(a.map(x=>(x-m)**2)));};
const load=(root,file)=>{const name=resolve(root,file); delete require.cache[name]; require(name); return globalThis.ColorRangeRecolor;};
function fixture(level) {
  const data=new Uint8ClampedArray(W*H*4), mask=new Uint8Array(W*H);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
    const p=at(x,y), inside=x>=8&&x<W-8&&y>=8&&y<H-8;
    const v=inside?level(x,y):38;
    data.set([v,v,v,255],4*p);
    mask[p]=inside?255:0;
  }
  return {data,mask};
}
const grain=(x,y)=>((x*17+y*7+(x*y)%11)%17)-8;
const crease=fixture((x,y)=>x===71||x===72?107+grain(x,y)*.25:(x<71?171:158)+grain(x,y));
const gradual=fixture((x,y)=>{
  if(x===75&&y===36)return 250;
  return 94+102*(.5-.5*Math.cos(Math.PI*(x-8)/(W-17)))+grain(x,y)*.7;
});
const lineOffset=y=>Math.floor((y-17)/3);
const shallow=right=>fixture(x=>x<71 ? 168 : x<=72 ? 124 : right);
const parallel=fixture((x,y)=>{
  const z=x-lineOffset(y);
  return z===56||z===57||z===61||z===62?104:165+grain(x,y)*.55;
});
function render(kernel,input,shade=50,area=null, {color=swatch,ref=166,target=0xa6a6a6}={}) {
  const out=area?new Uint8ClampedArray(4*(area.x1-area.x0+1)*(area.y1-area.y0+1)):input.data.slice();
  kernel.selectiveColorTransfer(input.data,W,H,{weights:input.mask,surfaceWeights:input.mask},target,color,{
    out,originalData:input.data,paintReferenceY:ref,paintReferences:input.refs,mode:'paint',referenceSpace:'photo',
    paintFinish:true,paintShape:true,flatShade:shade,patchBounds:area
  });
  return out;
}
const sampleRange=(out,x0,x1,y0=17,y1=65)=>{
  const a=[];for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)a.push(tone(out,x,y));return a;
};
function measures(kernel,shade) {
  const one=render(kernel,crease,shade), ramp=render(kernel,gradual,shade), lines=render(kernel,parallel,shade);
  const banks=[mean(sampleRange(one,63,68)),mean(sampleRange(one,75,80))];
  const incision=mean(sampleRange(one,71,72));
  const individual=[sigma(sampleRange(one,30,64)),sigma(sampleRange(one,80,108))];
  const gradient=mean(sampleRange(ramp,120,127))-mean(sampleRange(ramp,15,22));
  const spot=Math.abs(tone(ramp,75,36)-mean([tone(ramp,72,36),tone(ramp,78,36),tone(ramp,75,33),tone(ramp,75,39)]));
  const track=[55,56,57,59,60,61,62,63].map(x=>mean(Array.from({length:28},(_,i)=>tone(lines,x+lineOffset(i+24),i+24))));
  return {banks,incision,contrast:Math.min(...banks)-incision,individual,gradient,spot,track,one,ramp,lines};
}
// Both dark swatches reported in the Windows comparison. Automatic face
// references deliberately track each local tone, as they can in a real photo.
const darkCases = [
  { color:0x7a443c, target:0x929ba0, ref:151, low:94, high:204, groove:65, grain:5 },
  { color:0x15068f, target:0x140a12, ref:18, low:14, high:88, groove:5, grain:3 },
];
function darkPhoto(c) {
  const input=fixture((x,y)=>{
    if (y>=49 && y<=50) return c.groove;
    if (x===77 && y===22) return 250;
    return c.low+(c.high-c.low)*(.5-.5*Math.cos(Math.PI*(x-8)/(W-17)))+grain(x,y)*c.grain/8;
  });
  input.refs=new Uint16Array(input.mask.length);
  for(let i=0;i<input.refs.length;i++) input.refs[i]=Math.max(1,input.data[i*4])*256;
  return input;
}
function darkMetrics(kernel,c) {
  const input=darkPhoto(c), original=input.mask.slice();
  const result=[0,33,100].map(strength=>render(kernel,input,strength,null,c));
  const span=out=>mean(sampleRange(out,116,125,26,36))-mean(sampleRange(out,16,25,26,36));
  const face=(out,x,y)=>mean(sampleRange(out,x-2,x+2,y-2,y+2));
  const bank=(out)=>Math.min(face(out,112,45),face(out,112,54))-mean(sampleRange(out,109,115,49,50));
  const grainOut=out=>mean(Array.from({length:15},(_,i)=>sigma(sampleRange(out,100+i,100+i,27,39))));
  const spot=out=>Math.abs(tone(out,77,22)-(tone(out,74,22)+tone(out,80,22))/2);
  assert.deepEqual(input.mask,original,"relief slider does not change selection");
  assert.deepEqual(point(result[0],76,30),[(c.color>>16)&255,(c.color>>8)&255,c.color&255]);
  for(const out of result) assert.deepEqual(point(out,7,42),point(input.data,7,42));
  return {code:c.color.toString(16),source:span(input.data),span:result.map(span),depth:result.map(bank),
    grain:grainOut(input.data),grain100:grainOut(result[2]),spot:spot(result[2]),result};
}
const root=resolve(__dirname,'..'), prior=process.env.PAINT_RELIEF_BASELINE;
const files=['js/color-range-recolor.js','js/desktop/color-range-recolor.js'];
// 7a15a80, with its shipped 32% (recorded on these exact fixtures).
const recorded={contrast:13.378,gradient:22.764,individual:[.486,.506]};
const baseline=files.map(f=>prior?measures(load(prior,f),32):recorded);
const outputs=[];
const olderRoot=process.env.PAINT_DARK_RELIEF_OLDER;
const previousRoot=process.env.PAINT_DARK_RELIEF_PREVIOUS;
const reportDark=({result,...stats})=>JSON.stringify(stats,(_,v)=>typeof v==="number"?+v.toFixed(3):v);
for(const [label,baselinePath] of [["7a15a80",olderRoot],["974debe",previousRoot]]) if(baselinePath)
  for(const c of darkCases) console.log(label, reportDark(darkMetrics(load(baselinePath,files[0]),c)));
for(const [i,f] of files.entries()) {
  const kernel=load(root,f), m=measures(kernel,50), saved=measures(kernel,32), old=baseline[i];
  const rawNoise=sigma(sampleRange(crease.data,30,64)), oldSpan=old.gradient;
  const report = { beforeContrast:old.contrast, contrast:m.contrast, saved32:saved.contrast,
    grain:[rawNoise,...old.individual,...m.individual], oldSpan,newSpan:m.gradient, savedSpan:saved.gradient,
    oldSpanRetention:m.gradient/oldSpan, sameSettingRetention:saved.gradient/oldSpan,
    sourceGradient:mean(sampleRange(gradual.data,120,127))-mean(sampleRange(gradual.data,15,22)),
    spot:m.spot, parallel:m.track };
  console.log(f,JSON.stringify(report,(_,v)=>typeof v==='number'?+v.toFixed(3):v));
  assert.ok(m.contrast>=40 && saved.contrast>=40,'both sides of two-pixel engraved line remain at least 40 above it, including saved 32%');
  assert.ok(Math.max(...m.individual)<rawNoise*.35,'grain still reduced on both sides of the groove');
  assert.ok(m.banks[0]>m.banks[1]+3,'do not homogenize the two distinct planes across the line');
  assert.ok(saved.gradient>=oldSpan*.70 && m.gradient>=30,'retain at least 70% of the old ramp at the same setting; new default restores a stronger ramp');
  assert.ok(m.spot<6,'isolated highlight is not a step in the broad shading');
  const [left,a,b,gap1,gap2,c,d,right]=m.track;
  assert.ok(Math.min(left,gap1,gap2,right)-Math.max(a,b,c,d)>=40,'two staggered parallel grooves stay separate with clean paint between');
  assert.ok(Math.abs(a-b)<8 && Math.abs(c-d)<8,'two-pixel grooves are neither blurred nor broadened');
  const flankA=render(kernel,shallow(156)), flankB=render(kernel,shallow(165));
  for(let x=67;x<=70;x++)for(let y=27;y<=52;y++)
    assert.deepEqual(point(flankA,x,y),point(flankB,x,y),'a shallow groove blocks exposure borrowing from the opposite side');
  const plane=render(kernel,crease,0);
  assert.deepEqual(point(plane,71,42),[168,162,33],'0% retains exact flat swatch behavior');
  const box={x0:65,y0:22,x1:79,y1:52}, tile=render(kernel,crease,50,box);
  for(let y=box.y0;y<=box.y1;y++)for(let x=box.x0;x<=box.x1;x++){
    const k=4*((y-box.y0)*(box.x1-box.x0+1)+x-box.x0);
    assert.deepEqual(Array.from(tile.subarray(k,k+3)),point(m.one,x,y),'tile and eager render agree at groove');
  }
  assert.deepEqual(point(m.one,7,42),point(crease.data,7,42),'unselected pixels stay unchanged');
  const dark=darkCases.map(c=>darkMetrics(kernel,c));
  for(const caseResult of dark) console.log(f,reportDark(caseResult));
  for(const d of dark) {
    const [,weak,full]=d.span;
    assert.ok(weak>=15 && full-weak>=25,"33% already has visible relief; 100% adds at least 25 tone codes");
    assert.ok(full>=d.source*.70,"100% preserves at least 70% of the original broad lighting span with a dark swatch");
    assert.ok(d.depth[1]>=40 && d.depth[2]>=40,"dark colors retain a visibly cut two-pixel groove at both strengths");
    assert.ok(d.grain100<d.grain*.65,"even 100% keeps the lighting, not fine source noise");
    assert.ok(d.spot<7,"100% does not bring back an isolated specular speck");
  }
  outputs.push([m.one,m.ramp,m.lines,...dark.flatMap(d=>d.result)]);
}
assert.deepEqual(...outputs);
