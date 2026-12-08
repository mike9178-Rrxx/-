const assert = require('node:assert/strict');
const path = require('node:path');
require(require.main === module && process.argv[2] ? path.resolve(process.argv[2]) : '../js/color-range-recolor.js');

async function exercise(rotate, shiftX, shiftY) {
  const W = 112, H = 100, data = new Uint8ClampedArray(W*H*4);
  const transform = (x, y) => rotate ? [y+shiftX, W-x-1+shiftY] : [x+shiftX, y+shiftY];
  function index(x, y) {
    const [xx, yy] = transform(x, y);
    return yy*W + xx;
  }
  function pixel(x, y, r, g=r, b=r) { data.set([r,g,b,255], 4*index(x,y)); }
  for (let p=0; p<W*H; p++) data.set([32,32,32,255], 4*p);
  for (let y=25; y<=41; y++) for (let x=12; x<=39; x++) {
    let level = 212 - Math.max(0,Math.min(9,x-19))*10;
    if (x>19 && x<29) level += ((x*13+y*29+Math.floor(y/3)*11)%37)-18;
    pixel(x, y, level+1, level, level+2);
  }
  for (let y=28; y<=37; y++) for (let x=43; x<=54; x++) pixel(x,y,123,122,124);
  for (let x=40; x<=42; x++) pixel(x,32,123,122,124);
  for (let y=33; y<=38; y++) pixel(33,y,92,90,93);
  for (let y=27; y<=29; y++) pixel(32,y,155,48,53);
  const pick = async clicks => {
    const seeds = clicks.map(([x,y]) => {
      const [xx,yy] = transform(x,y), k = 4*index(x,y);
      return {x:xx,y:yy,target:{r:data[k],g:data[k+1],b:data[k+2]}};
    });
    return ColorRangeRecolor.buildConnectedSelectionAsync(data,W,H,{target:seeds[0].target,seeds,scope:'local',
      tolerance:40,coverage:70,autoEdgeBand:true,localBoundaryModel:true,allowGradualShading:true});
  };
  const seed = [16,30], other=[48,32], first=await pick([seed]);
  for (const x of [16,21,24,28,36]) assert.equal(first.weights[index(x,30)],255,'both observed flanks and their fold');
  for (let y=28; y<=37; y++) for(let x=43; x<=54; x++)
    assert.equal(first.weights[index(x,y)],0,'a one-pixel neck cannot bring in the neighboring plate');
  for(let y=33; y<=38; y++) assert.equal(first.weights[index(33,y)],0,'dark lettering');
  for(let y=27; y<=29; y++) assert.equal(first.weights[index(32,y)],0,'red marking');
  const joined=await pick([seed,other]);
  assert.equal(joined.weights[index(36,30)],255,'recomputing the first scope retains its second flank');
  assert.equal(joined.weights[index(...other)],255,'explicit second pick');
  console.log(rotate?'rotated':'translated',shiftX,shiftY,first.count,joined.count);
}
(async()=>{await exercise(false,0,0);await exercise(false,13,9);await exercise(true,5,-22);})()
  .catch(error=>{console.error(error);process.exitCode=1;});
