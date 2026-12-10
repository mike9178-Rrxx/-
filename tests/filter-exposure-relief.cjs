'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const lab = runInNewContext(readFileSync(resolve(__dirname, '../js/paint-match.js'), 'utf8')
  .replace('return { search, nearest };', 'return { lab };') + '\nPaintMatch.lab;');
const rgb = (data, x) => Array.from(data.slice(4*x, 4*x+3));
const toLab = rgb => lab('#' + rgb.map(v => v.toString(16).padStart(2, '0')).join(''));
const C = ([,a,b]) => Math.hypot(a,b);
const H = ([,a,b]) => Math.atan2(b,a)*180/Math.PI;
const hueDelta = (a,b) => Math.abs((H(a)-H(b)+540)%360-180);
const L = (data, x) => toLab(rgb(data,x))[0];
const W = 256;
const image = Uint8ClampedArray.from({length:4*W}, (_, i) => i%4===3 ? 255 : i>>2);
const mask = new Uint8Array(W).fill(255);
const gray = g => (g<<16)|(g<<8)|g;
function verify(name) {
  delete global.ColorRangeRecolor;
  require(name);
  function render(seed, tint, offset, patch) {
    const out = patch ? new Uint8ClampedArray(4*(patch.x1-patch.x0+1)) : image.slice();
    ColorRangeRecolor.selectiveColorTransfer(image,W,1,mask,gray(seed),tint,
      {mode:'color-filter', originalData:image, out, filterExposure:offset, patchBounds:patch});
    return out;
  }
  const results = [];
  for (const [name, seed, tint, dark, light, offset, clipped] of [
    ['light paint, darken a midtone groove',132,0xdacaab,110,142,-60,false],
    ['dark paint, lighten a midtone groove',132,0x294b39,110,142,60,false],
    ['white armor and brown paint',232,0x7a443c,198,225,-60,true],
    ['shadowed armor and pale paint',48,0xb7c7a8,44,66,60,true],
  ]) {
    const before = render(seed,tint,0), after = render(seed,tint,offset);
    const relief = L(before,light)-L(before,dark), afterRelief = L(after,light)-L(after,dark);
    const a = toLab(rgb(before,light)), b = toLab(rgb(after,light));
    const shift = b[0]-a[0], delta = hueDelta(a,b), chromaRatio = C(b)/C(a);
    results.push({name, relief, afterRelief, error:Math.abs(afterRelief-relief), shift, hueError:delta, chromaRatio});
    if (!clipped) {
      assert.ok(Math.abs(afterRelief-relief)<.3, name+': groove contrast remains when the translated pair fits');
      assert.ok(Math.abs(shift-offset)<.45, name+': requested shift with headroom');
      assert.ok(Math.abs(chromaRatio-1)<.1, name+': in-gamut chroma stays within 10%');
    } else {
      // After anchoring, the old brown/pale fixtures cannot move another
      // 60 L* as a pair: both would be outside sRGB L*=0..100. Keep the
      // gradient distinguishable within the reserved four L*, not clipped flat.
      assert.ok(afterRelief>1, name+': black/white headroom retains a readable tonal ordering');
      assert.ok(offset<0 ? b[0]<=4.2 : L(after,dark)>=95.8, name+': only the end reserve compresses');
      assert.ok(chromaRatio<1, name+': reduce chroma rather than clip RGB');
    }
    assert.ok(delta<5, name+': stable Lab hue '+delta);
    if(offset>0) assert.ok(chromaRatio<=1, name+': brighter should not gain chroma');
    const tile = render(seed,tint,offset,{x0:dark-2,x1:light+2,y0:0,y1:0});
    assert.deepEqual(tile,after.slice(4*(dark-2),4*(light+3)),name+': crop and full render agree');
    for (let x=1;x<256;x++) {
      assert.ok(L(after,x)+.28>=L(after,x-1),name+': lightness ramp must not reverse at '+x);
    }
    for(let x=1;x<256;x++){
      const goal = L(image,x)-L(image,seed)+toLab([tint>>16,tint>>8&255,tint&255])[0]+offset;
      if(goal>4.10 && goal<95.90) assert.ok(Math.abs(L(after,x)-goal)<.50,name+': no compression inside the drawable span');
    }
  }
  const saturated = [];
  for (const [seed,tint,x,offset] of [[132,0xff0000,192,-60],[150,0xff00ff,76,60]]) {
    const anchor = toLab([tint>>16,tint>>8&255,tint&255]);
    const after = toLab(rgb(render(seed,tint,offset),x));
    const goal = L(image,x)-L(image,seed)+anchor[0]+offset;
    const ratio = C(after)/C(anchor), hueError = hueDelta(anchor,after);
    assert.ok(Math.abs(after[0]-goal)<.32,'sRGB gamut mapping must not alter requested L*');
    assert.ok(hueError<5 && C(after)>10 && ratio<.8,'saturated paint gives up chroma before changing hue');
    saturated.push({offset, ratio, hueError});
  }
  console.log(name, 'gamut boundary:',JSON.stringify(saturated));
  console.log(name, 'filter exposure:',JSON.stringify(results));
  return results;
}
assert.deepEqual(verify('../js/color-range-recolor.js'),verify('../js/desktop/color-range-recolor.js'));

{
  // Use the editor's actual group-dispatch code with the real kernel and a
  // synthetic group. A shared mask must use the same curve in every strip.
  const app = readFileSync(resolve(__dirname, '../js/app.js'), 'utf8');
  const dispatch = app.slice(app.indexOf('  function transferPartRange('),
    app.indexOf('  async function preparePreviewInputs('));
  assert.ok(dispatch.includes('function transferPartRange('));
  const owners = new Uint16Array(W);
  owners.fill(1,0,120);
  owners.fill(2,120);
  const region = new Uint8Array(W).fill(1);
  region[154] = 0;
  const photoPartDraft = { group: { scoped: true, owners, members: [
    { part: { target: gray(232) }, region: null },
    { part: { target: gray(64) }, region }
  ] } };
  const route = runInNewContext(dispatch + '\ntransferPartRange;', {
    photoPartDraft, ColorRangeRecolor, unionBounds: (a,b) => b || a
  });
  const ref = gray(232), swatch = 0x7a443c;
  const expected = image.slice(), routed = image.slice();
  const opts = { mode: 'color-filter', filterExposure: -60, originalData: image };
  ColorRangeRecolor.selectiveColorTransfer(image,W,1,mask,ref,swatch,{ ...opts, out: expected, regionMask: region });
  route(image,W,1,{ weights:mask },ref,swatch,{ ...opts, out: routed, bounds:{ x0:0,x1:255,y0:0,y1:0 } });
  assert.deepEqual(routed,expected,'scoped multipart apply uses one exposure curve and respects exclusions');
  const tile = new Uint8ClampedArray(4*80);
  route(image,W,1,{ weights:mask },ref,swatch,{ ...opts, out: tile, patchBounds:{ x0:100,x1:179,y0:0,y1:0 } });
  assert.deepEqual(tile,expected.slice(400,720),'cross-owner preview tile equals full apply');
  console.log('Scoped multipart filter: shared tone curve, matching tile/apply and unchanged excluded pixel.');
}
