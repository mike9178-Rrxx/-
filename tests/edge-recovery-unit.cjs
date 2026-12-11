const assert=require('node:assert/strict');require('../js/color-range-recolor.js');const C=global.ColorRangeRecolor;
const cases=[['blue-red',[40,80,180],'#c8102e'],['red-blue',[180,45,55],'#1c4f9c'],['white-dark',[224,223,228],'#1c4f9c'],['gray-color',[70,72,75],'#328d56']];
function fixture(color){const W=32,H=24,d=new Uint8ClampedArray(W*H*4),core=new Uint8Array(W*H),gold=new Uint8Array(W*H);
 const rim=color.map(v=>Math.round(v*.82));
 for(let p=0;p<W*H;p++)d.set([145,150,140,255],p*4);
 for(let y=5;y<19;y++)for(let x=5;x<15;x++){const p=y*W+x;d.set([...color,255],p*4);core[p]=255;gold[p]=1;}
 for(let y=5;y<19;y++)for(let x=15;x<17;x++){const p=y*W+x;d.set([...rim,255],p*4);gold[p]=1;}
 // A wide same-paint bevel on the left must not be inferred as a thin residual.
 for(let y=5;y<19;y++)for(let x=1;x<5;x++)d.set([...rim,255],(y*W+x)*4);
 // White marking and black panel line touch the core along its top/bottom.
 for(let x=5;x<15;x++){d.set([250,250,250,255],(4*W+x)*4);d.set([6,6,6,255],(19*W+x)*4);}
 // Transparent candidate at the recovered edge stays protected.
 d[(10*W+15)*4+3]=4;gold[10*W+15]=0;gold[10*W+16]=0;
 return {W,H,d,core,gold};}
(async()=>{for(const [name,color,replacement] of cases){const f=fixture(color);const opts={target:{r:color[0],g:color[1],b:color[2]},edgeExpand:2};const before=f.core.slice();const res=C.refineSelectionEdges(f.d,f.W,f.H,f.core,opts);assert.deepEqual(f.core,before,'trusted core immutable');let fp=0,fn=0;for(let p=0;p<f.gold.length;p++){if(res.weights[p]&&!f.gold[p])fp++;if(!res.weights[p]&&f.gold[p])fn++;}console.log(name,{fp,fn,added:res.added.length/2});assert.equal(fp,0,name+' cross-color/structure contamination');assert.ok(fn<26,name+' residual decreases');assert.equal(res.weights[11*f.W+15],255,'confirmed rim fully repainted');assert.equal(res.weights[11*f.W+16],255,'second ring supported');const region=new Uint8Array(f.W*f.H).fill(1);for(let y=0;y<f.H;y++)region[y*f.W+16]=0;const restricted=C.refineSelectionEdges(f.d,f.W,f.H,f.core,{...opts,regionMask:region,restrict:true});assert.equal(restricted.weights[11*f.W+16],0);const out=f.d.slice();C.selectiveColorTransfer(out,f.W,f.H,res.weights,opts.target,replacement,{mode:'color-filter'});for(let p=0;p<f.gold.length;p++)if(!res.weights[p]||f.d[p*4+3]<8)assert.deepEqual(out.slice(p*4,p*4+4),f.d.slice(p*4,p*4+4));}
console.log('Source-independent edge recovery PASS');})().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={cases,fixture};
// Structural counterexample: a dark trough followed by a separate same-hue trim is not a residual.
{
 const W=10,H=8,d=new Uint8ClampedArray(W*H*4),core=new Uint8Array(W*H);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){let c=x<4?[40,80,180]:x===4?[24,48,108]:x===5?[37,74,166]:[245,245,245];d.set([...c,255],(y*W+x)*4);if(x<4)core[y*W+x]=255;}
 const r=C.refineSelectionEdges(d,W,H,core,{target:'#2850b4',edgeExpand:2});assert.equal(r.weights[3*W+4],0,'dark seam must block edge recovery');assert.equal(r.weights[3*W+5],0,'trim beyond seam protected');
 const roi=new Uint8Array(W*H);for(let y=0;y<H;y++)for(let x=0;x<=4;x++)roi[y*W+x]=1;
 const clipped=C.refineSelectionEdges(d,W,H,core,{target:'#2850b4',edgeExpand:2,restrict:true,regionMask:roi});assert.equal(clipped.weights[3*W+4],0,'ROI cannot hide the trim beyond a seam');
}
{
 const W=9,H=7,d=new Uint8ClampedArray(W*H*4),core=new Uint8Array(W*H),roi=new Uint8Array(W*H);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){d.set([...(x<4?[40,80,180]:x===4?[91,119,189]:[210,210,210]),255],(y*W+x)*4);if(x<4)core[y*W+x]=255;if(x<=4)roi[y*W+x]=1;}
 const opts={target:'#2850b4',edgeExpand:2,restrict:true,regionMask:roi};
 const aa=C.refineSelectionEdges(d,W,H,core,opts);assert.ok(aa.weights[3*W+4]>=175&&aa.weights[3*W+4]<=182,'70 percent paint mixture gets soft weight');assert.equal(aa.weights[3*W+5],0,'ROI stays hard boundary');
 for(let y=0;y<H;y++){d.set([33,66,148,255],(y*W+4)*4);d[(y*W+5)*4+3]=0;}
 const terminal=C.refineSelectionEdges(d,W,H,core,opts);assert.equal(terminal.weights[3*W+4],255,'opaque rim next to transparency retains full paint');assert.equal(terminal.weights[3*W+5],0);
 console.log('Dark trough, adjacent trim, mixed contour, transparent and ROI boundary PASS');
}
