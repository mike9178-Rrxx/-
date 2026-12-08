// Human-authored regions, in the supplied files' original pixel coordinates.
// 0 = protect, 1 = paint, 2 = uncertain; uncertainty is excluded from FN/FP.
const photos = [
  {name:'f91-shoulder',file:'F91.jpg',crop:[490,210,205,170],seed:[550,290],add:[627,310],repairSeeds:[[522,241],[535,312],[668,282]],
   paint:[[[506,220],[647,251],[674,265],[675,287],[652,348],[635,365],[593,363],[583,346],[533,304],[510,279]]],
   protect:[[[602,264],[640,266],[636,277],[599,276]],[[596,283],[634,285],[630,298],[609,295],[600,335],[587,333]]],
   uncertain:[],correctionROI:[[503,216],[676,256],[681,286],[650,365],[593,369],[522,307],[500,277]]},
  {name:'astray-shoulder',file:'pg红异端.jpg',crop:[405,245,160,135],seed:[450,322],add:[490,270],repairSeeds:[[483,338],[436,292]],
   paint:[[[433,274],[477,255],[541,256],[556,270],[551,279],[503,287],[490,305],[484,346],[473,360],[450,353],[419,337],[425,308]]],
   protect:[],uncertain:[],correctionROI:[[431,273],[475,251],[546,253],[560,272],[551,282],[502,290],[488,308],[487,348],[476,364],[446,357],[416,339],[421,306]]},
  {name:'god-blue-chest',file:'shen.jpg',crop:[425,238,85,110],seed:[457,297],add:[482,291],repairSeeds:[[445,267],[453,322],[483,253]],
   paint:[[[443,250],[487,246],[500,263],[491,307],[479,328],[457,336],[442,310],[437,285]]],
   protect:[],uncertain:[[[464,256],[487,256],[487,288],[464,288]]],correctionROI:[[439,247],[488,243],[503,263],[495,310],[480,332],[455,339],[438,312],[433,283]]},
  {name:'v2-dark-thigh',file:'v2ab.jpg',crop:[640,660,115,150],seed:[690,730],add:[710,708],repairSeeds:[[676,751]],
   paint:[[[674,682],[718,683],[719,722],[709,758],[688,780],[675,775],[668,740]]],
   protect:[],uncertain:[[[672,763],[693,763],[693,784],[672,784]]],correctionROI:[[671,678],[721,679],[724,722],[713,760],[690,784],[671,779],[664,740]]}
];

function polygonContains(x,y,points) {
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++) {
    const a=points[i],b=points[j];
    if((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;
  }
  return inside;
}
function annotate(W,H,c) {
  const labels=new Uint8Array(W*H);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
    const p=y*W+x;
    if(c.paint.some(poly=>polygonContains(x+.5,y+.5,poly))) labels[p]=1;
    if(c.protect.some(poly=>polygonContains(x+.5,y+.5,poly))) labels[p]=0;
  }
  const original=labels.slice();
  // Keep a three-pixel uncertainty band around hand-traced paint/detail edges.
  for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
    const p=y*W+x;
    for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++) {
      if(x+dx>=0&&x+dx<W&&y+dy>=0&&y+dy<H&&original[(y+dy)*W+x+dx]!==original[p])labels[p]=2;
    }
    if(c.uncertain.some(poly=>polygonContains(x+.5,y+.5,poly)))labels[p]=2;
  }
  return labels;
}

function synthetic(name) {
  const W=100,H=80,data=new Uint8ClampedArray(W*H*4),labels=new Uint8Array(W*H);
  const dark=name==='dark-background',noise=name==='noise',shade=name==='soft-shadow',hard=name==='hard-shadow';
  for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
    const armor=x>=10&&x<90&&y>=10&&y<70;
    let v=armor?(dark?76:224):(shade||hard||noise?60:dark?55:201);
    if(armor&&shade)v-=Math.round((x-10)*74/79);
    if(armor&&hard&&x>=50)v-=45;
    if(armor&&noise&&x>=30&&x<49&&y>=30&&y<49&&(x+y)%2===0)v-=16;
    let rgb=dark?[v,v+1,v+2]:[v,v,v+3];
    if(armor)labels[y*W+x]=1;
    if(armor&&x>=24&&x<34&&y>=18&&y<25){rgb=[195,25,35];labels[y*W+x]=0;}
    if(armor&&x===68&&y>=27&&y<53){rgb=[18,18,20];labels[y*W+x]=0;}
    data.set([...rgb,255],(y*W+x)*4);
  }
  return {name,W,H,data,labels,seed:[16,40],add:[78,40],tolerance:noise?12:40,coverage:70,edgeExpand:0};
}
module.exports={photos,annotate,polygonContains,synthetic};
