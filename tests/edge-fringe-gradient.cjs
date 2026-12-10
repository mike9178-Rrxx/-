'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.argv[2] || path.resolve(__dirname, '..');
const W = 96, H = 80;
const face = [244,239,224], wall = [44,45,47], rim = [185,193,206];
const cell = (x,y) => y*W+x;
const pixel = (bytes,p) => Array.from(bytes.subarray(4*p,4*p+3));
const mix = (a,b,t) => a.map((n,i)=>Math.round(n*t+b[i]*(1-t)));
const encode = n => 255*(n<=.0031308 ? n*12.92 : 1.055*n**(1/2.4)-.055);
const decode = n => n/255<=.04045 ? n/3294.6 : ((n/255+.055)/1.055)**2.4;
const light = c => encode(.2126*decode(c[0])+.7152*decode(c[1])+.0722*decode(c[2]));
const target = 0xf4efe0, replacement = 0x101354;
const settings = {target, scope:'local', seeds:[{x:23,y:37,target}], tolerance:40, coverage:70,
  edgeExpand:2, preciseSelection:true, localBoundaryModel:true, autoEdgeBand:true, allowGradualShading:true};

function scene(kind, slope) {
  const data = new Uint8ClampedArray(4*W*H), core = new Uint8Array(W*H);
  const fringe = [], protectedPixels = [], edge = y => 46+Math.floor((y-38)*slope);
  for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
    const p=cell(x,y), d=x-edge(y), inside=x>=9 && y>=7 && y<73;
    core[p]=inside && d<0 ? 255 : 0;
    let c=core[p]?face:wall;
    let positive=false, negative=!core[p];
    if (inside && d===0) {
      c=kind==='color insert'?[209,160,114]:kind==='engraving'?[65,70,78]:rim;
      positive=kind==='fringe' || kind==='two pixels';
      negative=!positive;
    }
    if (inside && kind==='two pixels' && d===1) {c=mix(rim,wall,.52);positive=true;negative=false;}
    if (inside && kind==='solid trim' && d>=1 && d<=5) c=rim;
    if (inside && kind==='groove' && d>=3 && d<9) {c=face;negative=false;}
    if (inside && kind==='engraving' && d>=1 && d<=6) {c=face;negative=false;}
    if (y>=15 && y<65) {
      if (positive) fringe.push(p);
      if (negative) protectedPixels.push(p);
    }
    data.set([...c,255],4*p);
  }
  return {data,core,fringe,protectedPixels,edge};
}
function measure(api, f, sel) {
  const {weights}=sel;
  const result={missed:f.fringe.filter(p=>!weights[p]).length,
    spill:f.protectedPixels.filter(p=>weights[p]>0).length};
  const colors={};
  for (const mode of ['paint','color-filter']) {
    const out=f.data.slice();
    api.selectiveColorTransfer(f.data,W,H,sel,target,replacement,{out,mode,referenceSpace:'photo',
      originalData:f.data,paintFinish:true,paintShape:true,paintReferences:sel.paintReferences});
    let unchanged=0, pale=0;
    for (const p of f.fringe) {
      const rgb=pixel(out,p);
      if (rgb.every((v,i)=>v===f.data[4*p+i])) unchanged++;
      // A successfully recolored optical edge should lie between the two
      // local rendered flanks in linear light. Count a visible excess separately.
      const y=Math.floor(p/W), front=pixel(out,cell(f.edge(y)-4,y)), back=pixel(out,cell(f.edge(y)+5,y));
      if(light(rgb)>Math.max(light(front),light(back))+10) pale++;
    }
    const changedNeighbors=f.protectedPixels.filter(p=>pixel(out,p).some((v,i)=>v!==f.data[4*p+i])).length;
    colors[mode]={unchanged,pale,changedNeighbors,sample:pixel(out,cell(f.edge(37),37))};
  }
  return {...result,colors};
}

async function run(kernel) {
  require(path.join(root,kernel));
  require(path.join(root,'js/recolor-range-job.js'));
  const api=globalThis.ColorRangeRecolor;
  for (const [kind,slope] of [['fringe',0],['fringe',.27],['fringe',1],['two pixels',-.34],
    ['solid trim',.27],['color insert',.27],['engraving',-.34],['groove',.27]]) {
    const f=scene(kind,slope), before=f.core.slice(), p=cell(f.edge(37),37);
    const fixed=api.refineSelectionEdges(f.data,W,H,f.core,settings);
    const photoBackground=await api.buildPhotoBackgroundAsync(f.data,W,H);
    const live=await globalThis.runRecolorRange({data:f.data,W,H},{...settings,photoBackground},()=>false,{workingPhaseBytes:{},workingPeakBytes:0},Infinity);
    for(const [route,sel] of [['fixed',fixed],['editor job',live]]) {
      const stats=measure(api,f,sel);
      console.log(kernel,kind,slope,route,JSON.stringify({fringe:f.fringe.length,weight:sel.weights[p],...stats}));
      assert.equal(stats.spill,0,'protected material has nonzero selection');
      assert.equal(stats.missed,0,'missed the independently labelled cast fringe');
      for(const row of Object.values(stats.colors)){assert.equal(row.unchanged,0);assert.equal(row.pale,0,"the selected transition must not keep a pale rim");assert.equal(row.changedNeighbors,0);}
      if(f.fringe.length) assert.ok(sel.weights[p]>=170 && sel.weights[p]<=220,'keep a fractional contour');
      if(kind==='two pixels') assert.ok(sel.weights[p+1]>65 && sel.weights[p+1]<sel.weights[p]-25);
    }
    assert.deepEqual(f.core,before);
  }
  const f=scene('fringe',.27), q=cell(f.edge(37),37);
  for(const gate of ['exclusionMask','regionMask']){
    const bitmap=new Uint8Array(W*H).fill(gate==='regionMask'?1:0);
    bitmap[q]=gate==='regionMask'?0:255;
    const clipped=api.refineSelectionEdges(f.data,W,H,f.core,{...settings,[gate]:bitmap,restrict:gate==='regionMask'});
    assert.equal(clipped.weights[q],0,gate);
  }
  f.core[q]=103;
  assert.equal(api.refineSelectionEdges(f.data,W,H,f.core,settings).weights[q],103,'preserve an existing partial weight');
}
(async()=>{for(const file of ['js/color-range-recolor.js','js/desktop/color-range-recolor.js'])await run(file);})()
  .catch(e=>{console.error(e);process.exitCode=1;});
