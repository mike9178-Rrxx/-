const assert = require('node:assert/strict');
const path = require('node:path');
const args = require.main === module ? process.argv.slice(2) : [];
const kernel = args.find(arg => !arg.startsWith('--'));
require(kernel ? path.resolve(kernel) : '../js/color-range-recolor.js');
const { buildPaintReferencesAsync, selectiveColorTransfer } = globalThis.ColorRangeRecolor;

const W = 520, H = 156, N = W * H;
const swatches = ['#699174', '#CBD0D6', '#284466', '#C43C42', '#8654AF', '#1E4B3A'];
const planes = [[167,171,174], [117,146,133]];
const paintAt = x => planes[Number(x >= 323)];
const at = (x,y) => y*W+x;
const linear = c => c <= 10 ? c/3294.6 : ((c/255+.055)/1.055)**2.4;
const encoded = c => Math.round(255*(c <= .0031308 ? c*12.92 : 1.055*c**(1/2.4)-.055));
const luminance = (image,p) => .2126*linear(image[4*p]) + .7152*linear(image[4*p+1]) + .0722*linear(image[4*p+2]);
const rgb = (image,p) => Array.from(image.subarray(4*p,4*p+3));
const lines = [
  {name:'straight', start:25, end:153, center:x => 44},
  {name:'diagonal', start:170, end:309, center:x => 32+.29*(x-170)},
  {name:'curved', start:344, end:495, center:x => 55+13*Math.sin((x-344)/22)}
];

function fixture(offset) {
  const source = new Uint8ClampedArray(4*N);
  const body = new Uint8Array(N), decal = new Uint8Array(N), wire = new Uint8Array(N);
  for (let y=0; y<H; y++) for (let x=0; x<W; x++) {
    const p = at(x,y);
    if (x>=9 && x<W-9 && y>=8 && y<=125) {
      const base = paintAt(x);
      let color = base;
      // Fixed coverage is shared by both overlapping writes, including this soft rim.
      body[p] = y===8 ? 112 : y===9 ? 197 : 255;
      const stripe = lines.find(line => x>=line.start && x<=line.end);
      if (stripe) {
        const center = stripe.center(x)+offset;
        const d = Math.abs(y-center), h = Math.abs(y-center-20);
        // The trough attenuates incident light without changing its pigment.
        const shade = d<=.55 ? .32 : d<=1.55 ? .63 : d<=2.35 ? .84 : 1;
        // One crisp reflection and two narrow, smoothly falling reflections.
        const gain = stripe.name==='straight' ? (h<=.55 ? .085 : 0) :
          h<=3.5 ? .085*Math.exp(-.5*(h/1.16)**2) : 0;
        color = base.map(c => encoded(linear(c)*shade+gain));
      }
      // An opaque, saturated printed stripe is a separate pigment on the plate.
      if (x>=279 && x<=281 && y>=101 && y<=121) {
        color = [152,48,21]; body[p]=0; decal[p]=255;
      }
      source.set([...color,255],4*p);
    } else if (x>=57 && x<=119 && y===143+offset) {
      // A very thin, independently lit object, separated by transparent pixels.
      source.set([71,76,79,255],4*p); wire[p]=255;
    }
  }
  return {source,body,decal,wire};
}

function paint(source,mask,refs,swatchHex,out) {
  selectiveColorTransfer(out,W,H,mask,'#a7abae',swatchHex,{mode:'paint',originalData:source,paintReferences:refs});
}

function contrast(image,p,left,right,shine) {
  const center = luminance(image,p);
  const flank = (shine ? Math.max : Math.min)(luminance(image,left),luminance(image,right));
  return (shine ? center-flank : flank-center)/flank;
}

function shoulderOrder(source,out,refs,x,y,shine) {
  // The true centre can fall between two camera pixels. Only require a strict
  // change where the source actually contains a distinct, visible shoulder.
  const sign = shine ? -1 : 1;
  const minimumStep = luminance(source,at(x,y-6)) * (shine ? .035 : .045);
  let tested=0, failures=0, reversed=0, example;
  for (const direction of [-1,1]) {
    let inner=at(x,y);
    for (let d=1; d<=6; d++) {
      const outer=at(x,y+direction*d);
      const inputStep=sign*(luminance(source,outer)-luminance(source,inner));
      if (inputStep>=minimumStep) {
        tested++;
        const outputStep=sign*(luminance(out,outer)-luminance(out,inner));
        if (outputStep<=0) {
          failures++;
          if (outputStep<0) reversed++;
          example ||= {x,innerY:(inner/W)|0,outerY:(outer/W)|0,
            source:[rgb(source,inner),rgb(source,outer)],output:[rgb(out,inner),rgb(out,outer)],
            references:[refs[inner]/256,refs[outer]/256]};
        }
      }
      inner=outer;
    }
  }
  return {tested,failures,reversed,example};
}

function profile(source,out,refs,phase,line,shine) {
  const row={phase,line:line.name,feature:shine?'highlight':'groove',sections:0,weak:0,lostOrder:0,
    shoulderSteps:0,badShoulders:0,reversedShoulders:0,minRetained:Infinity};
  for (let x=line.start+8; x<=line.end-8; x++) {
    const y=Math.round(line.center(x)+phase+(shine?20:0)), p=at(x,y), l=at(x,y-6), r=at(x,y+6);
    const original=contrast(source,p,l,r,shine), painted=contrast(out,p,l,r,shine);
    const fraction=painted/original;
    row.sections++;
    if (painted<=0) row.lostOrder++;
    // Relative local contrast accommodates the shoulder of a brighter coat's
    // tone curve. The source ink or reflection must remain readable on both sides.
    if (fraction<.45) row.weak++;
    if (fraction<row.minRetained) {
      row.minRetained=fraction;
      row.example={x,y,source:rgb(source,p),paint:rgb(out,p),flanks:[rgb(out,l),rgb(out,r)],
        reference:refs[p]/256,inputContrast:+original.toFixed(3),outputContrast:+painted.toFixed(3)};
    }
    const ordering=shoulderOrder(source,out,refs,x,y,shine);
    row.shoulderSteps+=ordering.tested;
    row.badShoulders+=ordering.failures;
    row.reversedShoulders+=ordering.reversed;
    if (ordering.example) row.shoulderExample ||= ordering.example;
  }
  row.minRetained=+row.minRetained.toFixed(3);
  return row;
}

const different = (a,b,p) => a[4*p]!==b[4*p] || a[4*p+1]!==b[4*p+1] ||
  a[4*p+2]!==b[4*p+2] || a[4*p+3]!==b[4*p+3];

(async () => {
  const results=swatches.map(swatch=>({swatch,profiles:[],splitDifferences:[0,0],outsideChanged:0,flatError:0,counterexampleError:0}));
  for (let phase=0; phase<4; phase++) {
    const {source,body,decal,wire}=fixture(phase);
    const masks=[body,body.map((w,p)=>p%W<294?w:0),body.map((w,p)=>p%W>197?w:0),decal,wire];
    const refs=[];
    for (const mask of masks) refs.push(await buildPaintReferencesAsync(source,W,H,mask,{referenceSpace:'photo'}));
    for (const result of results) {
      const target=Buffer.from(result.swatch.slice(1),'hex');
      const whole=source.slice();
      paint(source,body,refs[0],result.swatch,whole);
      for (const [route,order] of [[1,2],[2,1]].entries()) {
        const out=source.slice();
        for (const i of order) paint(source,masks[i],refs[i],result.swatch,out);
        for (let p=0; p<N; p++) if (different(out,whole,p)) result.splitDifferences[route]++;
      }
      for (let p=0; p<N; p++) if (!body[p] && different(whole,source,p)) result.outsideChanged++;
      for (const p of [at(55,108),at(226,108),at(457,108)]) for (let c=0; c<3; c++)
        result.flatError=Math.max(result.flatError,Math.abs(whole[4*p+c]-target[c]));
      for (const i of [3,4]) {
        const out=source.slice();
        paint(source,masks[i],refs[i],result.swatch,out);
        for (let p=0; p<N; p++) if (masks[i][p]) for (let c=0; c<3; c++)
          result.counterexampleError=Math.max(result.counterexampleError,Math.abs(out[4*p+c]-target[c]));
      }
      for (const line of lines) for (const shine of [false,true])
        result.profiles.push(profile(source,whole,refs[0],phase,line,shine));
    }
  }
  for (const r of results) {
    const totals=feature=>{
      const rows=r.profiles.filter(row=>row.feature===feature);
      return {sections:rows.reduce((n,row)=>n+row.sections,0),weak:rows.reduce((n,row)=>n+row.weak,0),
        steps:rows.reduce((n,row)=>n+row.shoulderSteps,0),badSteps:rows.reduce((n,row)=>n+row.badShoulders,0),
        reversedSteps:rows.reduce((n,row)=>n+row.reversedShoulders,0),
        minRetained:Math.min(...rows.map(row=>row.minRetained))};
    };
    r.grooves=totals('groove'); r.highlights=totals('highlight');
    r.passed=!r.grooves.weak && !r.grooves.badSteps && !r.highlights.weak && !r.highlights.badSteps &&
      !r.splitDifferences.some(Boolean) && !r.outsideChanged && r.flatError<=2 && r.counterexampleError<=2;
    if (!args.includes('--json')) console.log('Photo relief '+r.swatch+' '+(r.passed?'PASS':'FAIL')+
      ' | weak grooves '+r.grooves.weak+'/'+r.grooves.sections+', shoulder order '+r.grooves.badSteps+'/'+r.grooves.steps+
      ', weak highlights '+r.highlights.weak+'/'+r.highlights.sections+', highlight order '+r.highlights.badSteps+'/'+r.highlights.steps+
      ', split RGBA '+r.splitDifferences.join('/')+', outside '+r.outsideChanged+', flat/insert error '+r.flatError+'/'+r.counterexampleError);
  }
  if (args.includes('--json')) console.log(JSON.stringify({width:W,height:H,results}));
  assert.ok(results.every(r=>r.passed),'photo relief failed for '+results.filter(r=>!r.passed).map(r=>r.swatch).join(', '));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
