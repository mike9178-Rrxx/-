'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

const W = 24, H = 19, rimX = 8;
const at = (x,y) => y*W+x;
const decode = c => c <= 10 ? c / 3294.6 : ((c / 255 + .055) / 1.055) ** 2.4;
const Y = (rgba,p) => .2126*decode(rgba[4*p]) + .7152*decode(rgba[4*p+1]) + .0722*decode(rgba[4*p+2]);
const L = y => y <= .00885645 ? 903.2963*y : 116*Math.cbrt(y)-16;
const spearman = (a,b) => {
  const rank = values => {
    const ids = Array.from(values.keys()).sort((i,j)=>values[i]-values[j]);
    const ranks = [];
    for (let start=0;start<ids.length;) {
      let end=start+1;
      while (end<ids.length && values[ids[start]]===values[ids[end]]) end++;
      for (let i=start;i<end;i++) ranks[ids[i]]=(start+end-1)/2;
      start=end;
    }
    return ranks;
  };
  const x=rank(a), y=rank(b), mid=(x.length-1)/2;
  const sum=f=>x.reduce((r,n,i)=>r+f(n-mid,y[i]-mid),0);
  return sum((a,b)=>a*b)/Math.sqrt(sum(a=>a*a)*sum((_,b)=>b*b));
};

for (const name of ['../js/color-range-recolor.js','../js/desktop/color-range-recolor.js']) {
  require(path.resolve(__dirname,name));
  const {selectiveColorTransfer}=globalThis.ColorRangeRecolor;
  const original = new Uint8ClampedArray(4*W*H), weights = new Uint8Array(W*H);
  for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
    const f=221-(y-7)*4, front=[f-5,f,f+6], back=[28,32,34];
    const p=at(x,y);
    const weight=weights[p]=x<rimX?0:x===rimX?206:255;
    const rgb=front.map((v,c)=>Math.round(back[c]+(v-back[c])*weight/255));
    if (x===rimX && y===9) {
      // Blue reflection changes chroma without changing the direction of the
      // photographed diffuse ramp. The two neighboring mattes still agree.
      rgb[0]-=12; rgb[2]+=19;
    }
    original.set([...rgb,255],4*p);
  }
  const render=(weight,surface=weight)=>{
    const out=original.slice();
    selectiveColorTransfer(original,W,H,{weights:weight,surfaceWeights:surface},
      0xbabfc7,0x354584,{mode:'color-filter',referenceSpace:'photo',out});
    return out;
  };
  const out=render(weights);
  const land=Array.from({length:9},(_,i)=>at(rimX,5+i));
  const source=land.map(p=>L(Y(original,p))), painted=land.map(p=>L(Y(out,p)));
  const rho=spearman(source,painted);
  assert.ok(source.every((l,i)=>i===0||l<source[i-1]),'the textured source remains a falling ramp');
  console.log(name, JSON.stringify({source:source.map(x=>+x.toFixed(2)),painted:painted.map(x=>+x.toFixed(2)),rho}));
  assert.ok(rho>.95,'a persistent fractional rim must not brighten where its original luminance decreases: '+rho);
  assert.ok(painted[3]>painted[4] && painted[4]>painted[5],'the isolated failed matte must not flip neighboring levels');
  for (let y=0;y<H;y++) for (let x=0;x<rimX;x++) {
    const i=4*at(x,y);
    assert.deepEqual(out.subarray(i,i+4),original.subarray(i,i+4),'real neighboring material is not recolored');
  }
  // A soft stroke on an intact panel is not an antialiased silhouette:
  // removing true foreground/backdrop support must retain linear opacity.
  const manual = new Uint8Array(W*H).fill(255);
  const center=at(15,9);
  manual[center]=206;
  const transparentStroke=render(manual,new Uint8Array(W*H).fill(255));
  const opaque=render(new Uint8Array(W*H).fill(255));
  for (let c=0;c<3;c++) {
    const k=4*center+c;
    const expected=decode(original[k])*(1-206/255) + decode(opaque[k])*206/255;
    assert.ok(Math.abs(decode(transparentStroke[k])-expected)<.005,'manual fractional opacity stays intact');
  }
}
