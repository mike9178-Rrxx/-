const assert=require('node:assert/strict');
const {synthetic}=require('./part-selection-cases.cjs');
require('../js/color-range-recolor.js');const C=global.ColorRangeRecolor;
async function run(f,extra={}) {const k=(f.seed[1]*f.W+f.seed[0])*4,target={r:f.data[k],g:f.data[k+1],b:f.data[k+2]};return C.buildConnectedSelectionAsync(f.data,f.W,f.H,{target,seeds:[{x:f.seed[0],y:f.seed[1],target}],tolerance:f.tolerance,coverage:70,...extra});}
(async()=>{
 for(const name of ['white-background','dark-background','noise']) {
   const f=synthetic(name),r=await run(f);let fp=0,fn=0;
   for(let p=0;p<f.labels.length;p++){if(f.labels[p]===0&&r.weights[p])fp++;if(f.labels[p]===1&&!r.weights[p])fn++;}
   assert.equal(fp,0,name+' protection');assert.equal(fn,0,name+' paint coverage');
   const src=f.data.slice(),out=src.slice();C.selectiveColorTransfer(out,f.W,f.H,r,r.target,'#1c4f9c',{mode:'paint',originalData:src,paintReferenceY:r.paintReferenceY});
   for(let p=0;p<f.labels.length;p++)if(!f.labels[p])assert.deepEqual(out.slice(p*4,p*4+4),src.slice(p*4,p*4+4));
 }
 // The material-group browser fixture: two-pixel chips are enclosed noise,
 // while stickers, panel lines, wide insets and transparent cutouts stay out.
 {
   const W=100,H=52,data=new Uint8ClampedArray(W*H*4),labels=new Uint8Array(W*H);
   for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
     const p=y*W+x,a=x>=5&&x<43,b=x>=56&&x<95;
     let rgba=[145,147,149,255];
     if((a||b)&&y>=5&&y<46) {
       let shade=235-Math.floor(y*.55)+(b?4:0);
       const chip=(x===22&&y===13)||(x===32&&y===24)||(x>=15&&x<=16&&y===37)||
         (x===66&&y===26)||(x===80&&y>=35&&y<=36);
       if(chip)shade-=16;
       rgba=[shade+1,shade,shade+4,255];labels[p]=chip?2:1;
       if(x>=28&&x<33&&y>=8&&y<12){rgba=[206,28,35,255];labels[p]=0;}
       if(x>=64&&x<76&&y===31){rgba=[37,39,43,255];labels[p]=0;}
       if(x>=35&&x<39&&y>=32&&y<35){rgba=[185,185,185,255];labels[p]=0;}
       if((x===41||x===42)&&y>=19&&y<22){rgba=[20,21,22,255];labels[p]=0;}
       if(x===70&&y===12){rgba=[0,0,0,0];labels[p]=0;}
     }
     data.set(rgba,p*4);
   }
   const fixture={W,H,data,seed:[15,27],tolerance:12};
   const seeds=[[15,27],[75,18]].map(([x,y])=>{const k=(y*W+x)*4;return {x,y,target:{r:data[k],g:data[k+1],b:data[k+2]}};});
   for(const edgeExpand of [0,1,2]) {
     const together=await run(fixture,{seeds,edgeExpand});
     for(let p=0;p<labels.length;p++)assert.equal(!!together.weights[p],!!labels[p],'material fixture coverage/protection at '+p%W+','+(p/W|0));
     for(const order of [seeds,[...seeds].reverse()]) {
       const first=await run(fixture,{seeds:[order[0]],edgeExpand});
       const joined=await run(fixture,{seeds:[order[1]],materialWeights:first.materialWeights,edgeExpand});
       assert.deepEqual(joined.materialWeights,together.materialWeights,'separate material picks match simultaneous union');
     }
   }
 }
 // A shallow diagonal panel line must survive the same noise cleanup that
 // recovers the checkerboard fixture above, including its exposed endpoints.
 for(const direction of [-1,1])for(const length of [3,5,30]) {
   const W=80,H=80,data=new Uint8ClampedArray(W*H*4),seam=[];
   for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
     const armor=x>=10&&x<70&&y>=10&&y<70;
     const line=x>=25&&x<25+length&&y===(direction===1?x:79-x);
     const value=armor?(line?208:224):60;
     data.set([value,value,value+3,255],(y*W+x)*4);
     if(line)seam.push(y*W+x);
   }
   const original=data.slice(),fixture={W,H,data,seed:[16,40],tolerance:12};
   const selected=await run(fixture);
   for(const p of seam)assert.equal(selected.weights[p],0,'shallow diagonal seam stays protected');
   for(const edgeExpand of [0,1,2]) {
     const repaired=await run(fixture,{coreWeights:selected.coreWeights,materialWeights:selected.materialWeights,edgeExpand});
     for(const p of seam)assert.equal(repaired.weights[p],0,'cached repair keeps diagonal seam protected');
     const painted=data.slice();C.selectiveColorTransfer(painted,W,H,repaired,repaired.target,'#1c4f9c',{mode:'paint',originalData:data,paintReferenceY:repaired.paintReferenceY});
     for(const p of seam)assert.deepEqual(painted.slice(p*4,p*4+4),data.slice(p*4,p*4+4),'paint preserves diagonal seam');
   }
   assert.deepEqual(data,original,'selection and repair leave source pixels intact');
 }
 const gradual=synthetic('soft-shadow'),shade=await run(gradual,{seeds:[{x:16,y:40,target:'#dadadd'},{x:78,y:40,target:'#a0a0a3'}]});
 for(let p=0;p<gradual.labels.length;p++)assert.equal(!!shade.weights[p],!!gradual.labels[p],'extra shadow sample stays within original-reference constraints');
 const f=synthetic('hard-shadow'),single=await run(f),add=await run(f,{seeds:[{x:16,y:40,target:'#e0e0e3'},{x:78,y:40,target:'#b3b3b6'}]});
 assert.equal(single.weights[40*f.W+78],0,'ambiguous hard boundary asks for another seed');
 assert.equal(add.weights[40*f.W+78],255);
 for(const edgeExpand of [0,1,2]){
   const a=synthetic('noise'),regionMask=new Uint8Array(a.W*a.H).fill(1),exclusionMask=new Uint8Array(a.W*a.H);
   for(let y=0;y<a.H;y++)regionMask[y*a.W+50]=0;
   exclusionMask[31*a.W+32]=1;
   const r=await run(a,{restrict:true,regionMask,exclusionMask,edgeExpand});
   assert.equal(r.weights[31*a.W+32],0);assert.equal(r.weights[40*a.W+50],0);assert.equal(r.weights[40*a.W+75],0);
 }
 console.log('Part selection: coherent boundaries, smooth shading, noise, thin seams, ROI/exclusion PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
