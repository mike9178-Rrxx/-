'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const lab = runInNewContext(readFileSync(resolve(__dirname, '../js/paint-match.js'), 'utf8')
  .replace('return { search, nearest };', 'return { lab };') + '\nPaintMatch.lab;');
const rgb = n => [n >> 16 & 255, n >> 8 & 255, n & 255];
const gray = n => n * 0x010101;
const L = channels => lab('#' + channels.slice(0,3).map(v => v.toString(16).padStart(2, '0')).join(''))[0];
const huesOf = n => lab('#' + n.toString(16).padStart(6, '0'));
const angle = ([,a,b]) => Math.atan2(b,a) * 180 / Math.PI;
const hueError = (a,b) => Math.abs((angle(a)-angle(b)+540)%360-180);

function verify(file) {
  require(file);
  const kernel = globalThis.ColorRangeRecolor;
  function run(pixels, reference, swatch, exposure = 0) {
    const source = Uint8ClampedArray.from(pixels.flatMap(n => [...rgb(n),255]));
    const out = source.slice(), mask = new Uint8Array(pixels.length).fill(255);
    kernel.selectiveColorTransfer(source,pixels.length,1,mask,reference,swatch,
      {mode:'color-filter', originalData:source, out, filterExposure:exposure});
    return Array.from(pixels, (_,i) => Array.from(out.slice(4*i,4*i+3)));
  }
  function plane(color, swatch, offset) { return L(run([color],color,swatch,offset)[0]); }
  const white = 0xf3f3f3, yellow = 0xe5bb3f, deepBlue = 0x101354;
  // HSL 240°, 80% saturation, with lightness 10% vs 90%.
  const darkBlue = 0x05052e, paleBlue = 0xd1d1fa;
  const lightnessChange = plane(white,paleBlue,0)-plane(white,darkBlue,0);
  assert.ok(lightnessChange > 30, 'changing only paint lightness must move the white armor: '+lightnessChange);
  const swatchLab = huesOf(deepBlue), anchors = [white,yellow].map(color=>{
    const output = run([color],color,deepBlue)[0];
    const l = L(output), grayInput = L(rgb(color));
    assert.ok(Math.abs(l-swatchLab[0]) < .4, '0% aligns the matched surface with the swatch L*: '+l);
    assert.ok(hueError(huesOf(output.reduce((n,ch) => (n<<8)|ch,0)),swatchLab)<5,'0% stays in the same deep-blue hue');
    return {input:grayInput,result:l,error:Math.abs(l-swatchLab[0])};
  });
  assert.ok(plane(0x2b2b2b,paleBlue,0)-L(rgb(0x2b2b2b))>40,'dark armor takes a light swatch at zero');
  const levels = [18,41,80,110,128,160,200,243];
  const offsets = [-60,-40,0,40,60];
  const table = levels.map(n => {
    const c=gray(n), values=offsets.map(e=>plane(c,c,e)), base=values[2];
    assert.ok(Math.abs(base-L(rgb(c)))<.35,'tone anchor on a neutral surface');
    for (let i=1; i<values.length; i++) assert.ok(values[i]>=values[i-1], 'exposure never reverses at '+n);
    for (let i=0; i<values.length; i++) {
      const request=base+offsets[i];
      if (request>=4 && request<=96) assert.ok(Math.abs(request-values[i])<.45,'honor the full shift whenever it fits');
      else if (request<4) assert.ok(values[i]>=0 && values[i]<=4.2,'soft shadow toe only when necessary');
      else assert.ok(values[i]>=95.8 && values[i]<=100,'soft highlight shoulder only when necessary');
    }
    return {L:base, output:values, shift:values.map(v=>v-base)};
  });
  const mid = table[4];
  assert.ok(mid.shift[0]<=-50 && mid.output[1]-mid.output[0]>=8,'L* 53.6: -60 and -40 are visibly distinct');
  const midMirror=table[3];
  assert.ok(midMirror.shift[4]>=49.7 && midMirror.output[4]-midMirror.output[3]>=8,'L* 46.4: +60 and +40 visibly differ');
  const lower = table[2];
  assert.ok(lower.shift[0]<=-30 && lower.output[0]>0,'L* 34 can only darken by at most 34; keep it near, not at, black');
  const brightReference=white;
  const undercoat=run([gray(234),white,gray(250)],brightReference,deepBlue,0);
  const deep=run([gray(234),white,gray(250)],brightReference,deepBlue,-60);
  assert.ok(L(undercoat[0])<L(undercoat[1]) && L(undercoat[1])<L(undercoat[2]),'zero anchor preserves a white panel groove');
  assert.ok(L(deep[0])<L(deep[1]) && L(deep[1])<L(deep[2]),'even a full darken preserves distinguishable tones there');
  console.log(file,JSON.stringify({swatchL:swatchLab[0],lightnessChange,anchors,table}));
  return {lightnessChange,anchors,table};
}
assert.deepEqual(verify('../js/color-range-recolor.js'),verify('../js/desktop/color-range-recolor.js'));
