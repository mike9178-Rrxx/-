const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
const C = global.ColorRangeRecolor;

async function run() {
  const W = 128, H = 96;
  for (const shift of [0, 1, 2, 3]) {
    const data = new Uint8ClampedArray(W * H * 4);
    const ground = (x,y) => 37 + Math.floor((x + y) / 14);
    const plate = [34,48,74];
    const right = 75 + shift;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const g = ground(x,y), bg = [g+3,g,g+2];
      // The panel touches the top frame. The right edge has 50% native coverage.
      let rgb = x >= 30 && x <= right && y < 68 ? plate : bg;
      if (x === right+1 && y < 68) rgb = bg.map((v,c) => Math.round((v + plate[c]) / 2));
      if (y === 67 && x > right && x < right+12) rgb = plate;
      data.set([...rgb,255],4*(y*W+x));
    }
    const map = await C.buildPhotoBackgroundAsync(data,W,H);
    const p = (x,y) => x+W*y;
    assert.equal(C.photoBackgroundClass(map,40,0),0,'cropped armor');
    assert.equal(C.photoBackgroundClass(map,right+10,67),0,'single-pixel tip');
    assert.equal(C.photoBackgroundClass(map,right+1,40),1,'native mixture');
    assert.equal(C.photoBackgroundClass(map,right+2,40),2,'solid exterior');
    const opts = {scope:'local',target:{r:plate[0],g:plate[1],b:plate[2]},seeds:[{x:40,y:40}], photoBackground:map,
      tolerance:65,coverage:85,localBoundaryModel:true,allowGradualShading:true,autoEdgeBand:true,captureStages:true};
    const pick = await C.buildConnectedSelectionAsync(data,W,H,opts);
    assert.equal(pick.weights[p(40,40)],255);
    assert.equal(pick.weights[p(right+10,67)],255);
    assert.equal(pick.stages.connected[p(right+1,40)],0,'mixture must never relay propagation');
    assert.ok(Math.abs(pick.weights[p(right+1,40)]-128)<18,'measured soft rim');
    assert.equal(pick.weights[p(right+2,40)],0);
    const mixed = await C.buildConnectedSelectionAsync(data,W,H,{...opts,seeds:[{x:right+1,y:40}]});
    assert.equal(mixed.coreWeights[p(right+1,40)],0,'click keeps the mixed sample fractional');
    assert.equal(mixed.weights[p(right,40)],255,'mixed click reaches measured interior');
    assert.ok(Math.abs(mixed.weights[p(right+1,40)]-128)<18);
    assert.equal(mixed.weights[p(right+3,40)],0);
    const regionMask = new Uint8Array(W*H).fill(255);
    const edits = [{kind:'protect',x:40,y:40,radius:4},{kind:'keep',x:40,y:40,radius:1}];
    const region = await C.buildConnectedSelectionAsync(data,W,H,{...opts,scope:'region',regionMask,photoBackgroundEdits:edits});
    assert.equal(region.weights[p(42,40)],0);
    assert.equal(region.weights[p(40,40)],255);
    assert.equal(region.weights[p(right+2,40)],0);
    const groundSeed = {x:6,y:6,target:{r:ground(6,6)+3,g:ground(6,6),b:ground(6,6)+2}};
    const shifted = await C.buildConnectedSelectionAsync(data,W,H,{...opts,seeds:[...opts.seeds,groundSeed]});
    assert.equal(shifted.weights[p(13,6)],0,'a background-like click cannot unlock the floor');
  }
  // Simulate the ambiguous native classification of an overexposed panel:
  // the clipped pigment reads the same as the sweep, between two shaded ribs.
  const data=new Uint8Array(W*H*4), classes=new Uint8Array(W*H).fill(2);
  for(let y=0;y<H;y++) for(let x=0;x<W;x++) {
    const rib=y>=12 && y<=80 && (x>=59 && x<=61 || x>=67 && x<=69);
    const c=rib ? 240 : 253, p=y*W+x;
    data.set([c,c,c,255],4*p);
    if(rib) classes[p]=0;
  }
  const close=await C.buildConnectedSelectionAsync(data,W,H,{target:0xfdfdfd,scope:'local',
    seeds:[{x:64,y:40}],photoBackground:{width:W,height:H,classes,reliable:true},
    tolerance:40,coverage:70,autoEdgeBand:true,localBoundaryModel:true});
  assert.ok(close.weights[40*W+64]>0,'a clipped click bracketed by paint gets local structural support');
  assert.equal(close.weights[40*W+20],0,'identical distant backdrop remains protected');
  const scale=4, GW=W*scale, GH=H*scale, graded=new Uint8Array(GW*GH*4);
  for(let y=0;y<GH;y++) for(let x=0;x<GW;x++) {
    // A single off-centre light produces a range which is not repeated on
    // the opposite border. The fine grain and tint of the sweep stay similar.
    const xx=x/scale, yy=y/scale;
    const light=Math.round(58*Math.exp(-((xx/72)**2+((yy-58)/28)**2)));
    const grain=((x*17+y*23)%5)-2, base=18+light+grain;
    const rgb=xx>=45 && xx<=62 && yy>=35 && yy<=73 ? [35,41,57] : [base+4,base,base+3];
    graded.set([...rgb,255],4*(y*GW+x));
  }
  const gradedMap=await C.buildPhotoBackgroundAsync(graded,GW,GH);
  for(const [x,y] of [[1,53],[15,61],[23,48],[20,72]]) assert.equal(C.photoBackgroundClass(gradedMap,x*scale,y*scale),2,'asymmetric illuminated grain');
  assert.equal(C.photoBackgroundClass(gradedMap,52*scale,55*scale),0,'dark cool surface in the graded scene');
  let checks=0;
  const cancelled=await C.buildPhotoBackgroundAsync(graded,GW,GH,{isCancelled:()=>++checks>1});
  assert.equal(cancelled,null,'photo analysis yields to cancellation');
  console.log('Photo backdrop: gradients, native translations, cropped panel, thin tip, measured edge, Shift and bounded edits PASS');
}
run().catch(error=>{ console.error(error); process.exitCode=1; });
