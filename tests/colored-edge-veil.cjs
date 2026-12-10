'use strict';

const assert = require('node:assert/strict');

// A slanted golden armor silhouette against a dark surface, downsampled
// through a short antialiasing ramp. No user images enter the test.
const W = 92, H = 80, front = [231,184,34], back = [22,26,30], target = 0xe7b822;
const ratio = [.82,.59,.36,.18], outline = y => 44 + Math.round((y - 39)*.265);
const p = (x,y) => y*W+x;
const pixel = (a,i) => Array.from(a.subarray(4*i,4*i+3));
const mix = (a,b,t) => a.map((v,i) => Math.round(t*v + (1-t)*b[i]));
const data = new Uint8ClampedArray(W*H*4), isolated = new Uint8Array(W*H);
for(let y=0;y<H;y++) for(let x=0;x<W;x++){
  const d=x-outline(y), i=p(x,y);
  // The next amber part is separated by a four-pixel band of black.
  const rgb=d<0 ? front : d<ratio.length ? mix(front,back,ratio[d]) : d<8 ? back : [173,123,50];
  data.set([...rgb,255],4*i);
  isolated[i]=d<0 ? 255 : 0;
}

for(const file of ['../js/color-range-recolor.js','../js/desktop/color-range-recolor.js']){
  require(file);
  const api=globalThis.ColorRangeRecolor;
  const opts={target,preciseSelection:true,edgeExpand:5,scope:'local',tolerance:22,coverage:70,
    localBoundaryModel:true,allowGradualShading:true,autoEdgeBand:true,seeds:[{x:20,y:34,target}]};
  const refinement = api.refineSelectionEdges(data,W,H,isolated,opts);
  const built = api.buildColorRangeMask(data,W,H,opts);
  for(const [source,result] of [['fixed-mask',refinement],['automatic',built]]){
    const weights = result.weights, sample=[...weights.subarray(p(outline(39),39),p(outline(39)+4,39))];
    const stats={sample, missedLowTail:0, unchangedPaint:0, unchangedFilter:0, warmOriginal:0, warmPaint:0, warmFilter:0, changedNeighbors:0};
    const warm = ([r,g,b]) => r-b > 18 && g-b > 12;
    const outputs = ['paint','color-filter'].map(mode => {
      const out=data.slice();
      api.selectiveColorTransfer(out,W,H,result,target,'#101354',{
        mode,referenceSpace:'photo',originalData:data,paintFinish:true,paintShape:true
      });
      if (mode==='color-filter') {
        const inPlace = data.slice();
        api.selectiveColorTransfer(inPlace,W,H,result,target,'#101354',{mode,referenceSpace:'photo'});
        assert.deepEqual(inPlace,out,'in-place filtering reads immutable original flanks');
      }
      return out;
    });
    for(let y=17;y<=62;y++){
      const edge=outline(y);
      for(let x=edge+2;x<edge+4;x++){
        const i=p(x,y), original=pixel(data,i).join(',');
        stats.missedLowTail += Number(!weights[i]);
        stats.unchangedPaint += Number(pixel(outputs[0],i).join(',')===original);
        stats.unchangedFilter += Number(pixel(outputs[1],i).join(',')===original);
        stats.warmOriginal += Number(warm(pixel(data,i)));
        stats.warmPaint += Number(warm(pixel(outputs[0],i)));
        stats.warmFilter += Number(warm(pixel(outputs[1],i)));
      }
      for(let x=edge+4;x<W;x++){
        const i=p(x,y), original=pixel(data,i).join(',');
        stats.changedNeighbors += Number(weights[i]!==0 || outputs.some(out=>pixel(out,i).join(',')!==original));
      }
    }
    console.log(file,source,stats);
    assert.equal(stats.changedNeighbors,0,'pure neighboring colors must not change: '+source);
    assert.ok(stats.missedLowTail <= 2, 'retain physically supported low-coverage tail along the sloping edge: '+source);
    assert.ok(sample.every((w,i)=>Math.abs(w/255-ratio[i])<.06),'recovered silhouette is a weighted seam, not dilation');
    assert.ok(stats.unchangedPaint<=2 && stats.unchangedFilter<=2,'paint and filter both actually recolor the repaired low-alpha pixels');
    assert.ok(stats.warmPaint+stats.warmFilter < stats.warmOriginal, 'warm residue falls in both final images on this synthetic rim');
    for(const out of outputs) {
      const k=p(outline(39)+2,39);
      const rgb=pixel(out,k);
      const original=pixel(data,k);
      assert.ok(rgb[0]-rgb[2]<original[0]-original[2],'final image is less yellow at the recovered border');
    }
  }
  const narrow = data.slice(), clipped = new Uint8Array(W*H);
  for(let y=0;y<H;y++) {
    const x=outline(y);
    for(let d=0;d<4;d++) narrow.set([...mix(front,back,[.69,.26,0,0][d]),255],4*p(x+d,y));
    clipped.fill(1,y*W,p(x+1,y)); // User constraint ends between the two mixed pixels.
  }
  const requested = {...opts,edgeExpand:2};
  const narrowMask = api.refineSelectionEdges(narrow,W,H,isolated,requested).weights;
  const cropMask = api.refineSelectionEdges(narrow,W,H,isolated,{...requested,restrict:true,regionMask:clipped}).weights;
  const i = p(outline(39),39);
  const narrowWeights = Array.from(narrowMask.subarray(i,i+3));
  assert.ok(narrowWeights[1]>40 && narrowWeights[1]<90,'default two-pixel setting preserves the dimmer mixed sample');
  assert.equal(narrowWeights[2],0);
  assert.equal(cropMask[i+1],0,'never grow paint across a user constraint');
  console.log(file,'default 2px',narrowWeights,'outside constraint',cropMask[i+1]);
  const flatInsert = data.slice();
  for(let y=0;y<H;y++) for(let d=0;d<4;d++) flatInsert.set([...mix(front,back,.36),255],4*p(outline(y)+d,y));
  const darkMaterial=api.refineSelectionEdges(flatInsert,W,H,isolated,opts).weights;
  for(let y=17;y<=62;y++) for(let d=0;d<4;d++) assert.equal(darkMaterial[p(outline(y)+d,y)],0,
    'a constant dark ochre trim is not physical foreground alpha');
}


// The editor builds a background map before issuing the pick. A kernel test
// without that map can pass while the same mask used by the UI still underfills.
(async () => {
  const width=114,height=80, edgeX=y=>54+Math.round((y-39)*.265);
  const image=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const d=x-edgeX(y), weight=x>=9&&y>=8&&y<height-8?(d<0?1:ratio[d]||0):0;
    const other=x>=88&&x<101&&y>=67&&y<=72?[230,181,44]:x>=76&&x<105&&y>16&&y<63?[173,124,51]:back;
    image.set([...mix(front,other,weight),255],4*(y*width+x));
  }
  for(const file of ['../js/color-range-recolor.js','../js/desktop/color-range-recolor.js']){
    delete require.cache[require.resolve(file)];
    require(file);
    const api=globalThis.ColorRangeRecolor;
    const photoBackground=await api.buildPhotoBackgroundAsync(image,width,height);
    assert.ok(photoBackground.reliable && photoBackground.edgePixels.length);
    const opts={target,preciseSelection:true,edgeExpand:5,scope:'local',tolerance:22,coverage:70,
      localBoundaryModel:true,allowGradualShading:true,autoEdgeBand:true,photoBackground,
      seeds:[{x:22,y:34,target},{x:92,y:69,target:0xe6b52c}]};
    const result=await api.buildConnectedSelectionAsync(image,width,height,opts);
    let missing=0,spill=0,sliverAmbiguous=0;
    for(let y=17;y<=62;y++){
      const base=y*width+edgeX(y), i=base+3;
      if(photoBackground.classes[i]===1)sliverAmbiguous++;
      missing+=Number(!result.weights[i]);
      for(let q=base+4;q<(y+1)*width;q++)spill+=Number(!!result.weights[q]);
    }
    console.log(file,'editor background map / appended seed', {missing,spill,sliverAmbiguous});
    assert.ok(sliverAmbiguous>0,'fixture covers dip into background-classified samples');
    assert.equal(spill,0);
    assert.ok(missing<=2,'optical foreground survives the actual background map');
    const point=39*width+edgeX(39)+3;
    const denied=new Uint8Array(width*height);
    denied[point]=1;
    const protectedResult=await api.buildConnectedSelectionAsync(image,width,height,{...opts,exclusionMask:denied});
    assert.equal(protectedResult.weights[point],0,'manual erasure/protection always takes priority');
  }
})().catch(error=>{console.error(error); process.exitCode=1;});
