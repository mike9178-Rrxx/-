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
  for (const [name, seed, tint, dark, light, offset] of [
    ['medium-tone groove, darken',132,0x7a443c,110,142,-60],
    ['medium-tone groove, brighten',132,0xb7c7a8,110,142,60],
    ['white armor and brown paint',232,0x7a443c,198,225,-60],
    ['shadowed armor and pastel paint',48,0xb7c7a8,44,66,60],
  ]) {
    const before = render(seed,tint,0), after = render(seed,tint,offset);
    const relief = L(before,light)-L(before,dark), afterRelief = L(after,light)-L(after,dark);
    const a = toLab(rgb(before,light)), b = toLab(rgb(after,light));
    const shift = b[0]-a[0], delta = hueDelta(a,b), chromaRatio = C(b)/C(a);
    results.push({name, relief, afterRelief, error:Math.abs(afterRelief-relief), shift, hueError:delta, chromaRatio});
    assert.ok(Math.abs(afterRelief-relief)<.3, name+': cut a groove to the same L*: '+JSON.stringify(results.at(-1)));
    assert.ok(Math.sign(shift)===Math.sign(offset) && Math.abs(shift)>20, name+': exposure must visibly change');
    if (seed===232 || seed===48) assert.ok(Math.abs(shift-offset)<.45, name+': requested shift with headroom');
    assert.ok(delta<5, name+': stable Lab hue '+delta);
    assert.ok(Math.abs(chromaRatio-1)<.1, name+': stay within 10% chroma when the color fits in gamut');
    if (offset>0) assert.ok(chromaRatio<=1, name+': brighter should not gain chroma');
    const tile = render(seed,tint,offset,{x0:dark-2,x1:light+2,y0:0,y1:0});
    assert.deepEqual(tile,after.slice(4*(dark-2),4*(light+3)),name+': crop and full render agree');
    const unique = new Set();
    for (let x=1;x<256;x++) {
      assert.ok(L(after,x)+.26>=L(after,x-1), name+': lightness ramp must not reverse at '+x);
      unique.add(rgb(after,x).join(','));
    }
    assert.ok(unique.size>=145,name+': rolloff must not crush a large region to black or white: '+unique.size);
  }
  const saturated = [];
  for (const [seed, tint, x, offset] of [[132,0xff0000,128,-60],[132,0x0000ff,117,-60],[76,0xff00ff,84,60]]) {
    const before = toLab(rgb(render(seed,tint,0),x));
    const after = toLab(rgb(render(seed,tint,offset),x));
    const ratio = C(after)/C(before), hueError = hueDelta(before,after);
    const neutral = toLab(rgb(render(seed,0x888888,offset),x));
    assert.ok(Math.abs(after[0]-neutral[0])<.32,'sRGB gamut mapping must not alter the requested L*');
    assert.ok(hueError<5 && ratio>.30 && ratio<.8,'saturated paint gives up chroma before changing hue');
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
