const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const C = global.ColorRangeRecolor;

// Smoothly lit neutral paint with chroma noise at almost constant brightness.
// The external bevel rises sharply towards the light before the background.
async function run() {
  const W = 144, H = 94, rgba = new Uint8ClampedArray(W*H*4);
  const p = (x,y) => y*W+x;
  for (let y=0;y<H;y++) for(let x=0;x<W;x++) {
    let rgb=[15,14,17];
    if (x>=18 && x<=126 && y>=16 && y<=79) {
      const v=Math.round(187+17*(x-18)/108);
      rgb=[v,v,v];
      if(y===16) rgb=[244,245,244];
      if(y===17) rgb=[211,212,211];
      if(x>=63 && x<=66 && y>=41 && y<=46)
        rgb=(x===64 && (y===43 || y===44)) ? [193,201,186] : [193,195,207];
      if(x>=95 && x<=109 && y===50) rgb=[131,32,29];
      if(x>=89 && x<=102 && y===35) rgb=[249,249,249];
      if((x===46 || x===47) && y>=52 && y<=57) rgb=y===57?[133,133,133]:[70,70,70];
    }
    if(y===15 && x>=18 && x<=126) rgb=[122,122,124];
    rgba.set([...rgb,255],4*p(x,y));
  }
  const bg=await C.buildPhotoBackgroundAsync(rgba,W,H);
  const opts={scope:'local',target:{r:195,g:195,b:195},seeds:[{x:62,y:44}],
    tolerance:40,coverage:70,localBoundaryModel:true,allowGradualShading:true,autoEdgeBand:true,
    photoBackground:bg,captureStages:true};
  const sel=await C.buildConnectedSelectionAsync(rgba,W,H,opts);
  assert.equal(sel.stages.connected[p(64,43)],255,'same neutral paint under chroma noise');
  assert.equal(sel.weights[p(62,16)],255,'bright paint at the solid inner bevel');
  assert.ok(sel.weights[p(62,15)]>0 && sel.weights[p(62,15)]<255,'partial coverage at the photographic silhouette');
  assert.equal(sel.weights[p(62,14)],0);
  assert.ok(sel.weights[p(46,57)]>80 && sel.weights[p(46,57)]<180,'mixed terminus of a recessed slot');
  assert.equal(sel.weights[p(46,56)],0,'ink stays outside the paint mask');
  for(let x=95;x<=109;x++) assert.equal(sel.weights[p(x,50)],0,'printed line retains original color');
  const rimPick=await C.buildConnectedSelectionAsync(rgba,W,H,{...opts,
    seeds:[{x:62,y:16}],target:{r:244,g:245,b:244}});
  assert.equal(rimPick.weights[p(62,44)],255,'a click along a continuous bright bevel reaches its supporting paint');
  const printPick=await C.buildConnectedSelectionAsync(rgba,W,H,{...opts,
    seeds:[{x:96,y:35}],target:{r:249,g:249,b:249}});
  assert.equal(printPick.weights[p(96,38)],0,'white lettering inside a panel does not seed the surrounding paint');
  console.log('Neutral paint texture, bright bevel, mixed contour, background and printed line PASS');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
