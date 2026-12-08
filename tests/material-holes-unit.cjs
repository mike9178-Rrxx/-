const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');

const { buildConnectedSelectionAsync, selectiveColorTransfer } = globalThis.ColorRangeRecolor;
const W = 13, H = 13;
const index = (x, y) => y * W + x;

async function selection(surface, features, extra = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const rgb = x >= 2 && x <= 10 && y >= 2 && y <= 10 ? surface : [30, 30, 30];
    data.set([...rgb, 255], index(x, y) * 4);
  }
  for (const [x, y, rgb] of features) data.set(rgb.length === 4 ? rgb : [...rgb, 255], index(x, y) * 4);
  return buildConnectedSelectionAsync(data, W, H, {
    target: { r: surface[0], g: surface[1], b: surface[2] },
    seeds: [{ x: 2, y: 2 }], tolerance: 0, coverage: 0, ...extra
  });
}

(async () => {
  for (const [surface, hole] of [
    [[175, 175, 175], [164, 164, 164]],
    [[176, 194, 197], [164, 182, 185]],
    [[237, 237, 237], [247, 247, 247]]
  ]) {
    const features = [[6, 6, hole], [8, 6, [245, 30, 80]]];
    const baseline = await selection(surface, features, { fillHoles: false });
    const result = await selection(surface, features, { edgeExpand: 2 });
    assert.equal(baseline.weights[index(6, 6)], 0);
    assert.equal(result.coreWeights[index(6, 6)], 0);
    assert.equal(result.weights[index(6, 6)], 255);
    assert.equal(result.weights[index(8, 6)], 0);
    assert.equal(result.holeCount, 1);
    assert.equal(result.count, baseline.count + 1);
    assert.equal(result.outline.length, baseline.outline.length - 16);
  }

  const gray = [175, 175, 175], near = [164, 164, 164];
  const previous = new Uint8Array(W * H);
  const exclusionMask = new Uint8Array(W * H);
  const regionMask = new Uint8Array(W * H).fill(1);
  const mask = [index(3, 3), index(4, 4), index(6, 5), index(7, 6)];
  for (const p of mask) previous[p] = 255;
  exclusionMask[index(3, 3)] = exclusionMask[index(6, 5)] = 1;
  regionMask[index(4, 4)] = 0;
  const guarded = await selection(gray, [
    [6, 5, near], [7, 6, [...near, 7]],
    ...Array.from({ length: 5 }, (_, x) => [x + 4, 8, near])
  ], { edgeExpand: 2, restrict: true, regionMask, exclusionMask, materialWeights: previous });
  for (const p of [...mask, index(6, 8)]) {
    assert.equal(guarded.weights[p], 0);
    assert.equal(guarded.paintWeights[p], 0);
  }
  for (const p of [index(3, 3), index(4, 4), index(6, 5)]) {
    assert.equal(guarded.materialWeights[p], 255, 'temporary exclusions and clipping do not erase prior membership');
  }
  assert.equal(guarded.materialWeights[index(7, 6)], 0, 'invalid transparent history is ignored');
  assert.equal(guarded.materialCount, guarded.paintCount + 3);
  assert.deepEqual(guarded.paintWeights, guarded.weights, 'display and paint agree after clipping');

  const mixedCavity = await selection(gray, [[5, 6, near], [6, 6, [150, 164, 150]]]);
  assert.equal(mixedCavity.holeCount, 0);
  const diagonalOpening = await selection(gray, [
    [5, 5, near], [4, 4, near], [3, 3, near], [2, 2, near]
  ], { seeds: [{ x: 3, y: 2 }] });
  assert.equal(diagonalOpening.holeCount, 0);
  const history = new Uint8Array(W * H);
  history[index(0, 0)] = 255;
  const union = await selection(gray, [], { materialWeights: history, materialReferenceY: 170 });
  assert.equal(union.weights[0], 0);
  assert.equal(union.materialWeights[0], 255);
  assert.equal(union.paintWeights[0], 0, 'paint cannot write to a prior member outside the current outline');
  assert.strictEqual(union.paintWeights, union.weights, 'previous members never enlarge a new paint operation');
  assert.equal(union.paintCount, union.count);
  assert.equal(union.materialHistogram[30], 1);
  assert.equal(union.materialHistogram[175], union.count);
  assert.equal(union.paintReferenceY, 170, 'subsequent applications retain the established material reference');

  const samples = [{ x: 0, y: 0, target: '#969696' }, { x: 1, y: 0, target: '#9c9c9c' }];
  const strip = Uint8ClampedArray.of(150, 150, 150, 255, 156, 156, 156, 255, 162, 162, 162, 255);
  const orderPick = seeds => buildConnectedSelectionAsync(strip, 3, 1, {
    target: seeds[0].target, seeds, tolerance: 0, coverage: 0
  });
  const forward = await orderPick(samples);
  const reverse = await orderPick([...samples].reverse());
  assert.equal(forward.count, 3);
  assert.deepEqual(reverse.materialWeights, forward.materialWeights);
  assert.deepEqual(reverse.materialHistogram, forward.materialHistogram);
  assert.equal(reverse.paintReferenceY, forward.paintReferenceY);

  // Neither simultaneous Shift picks nor historical membership may bridge a
  // cavity that neither local range includes by itself.
  const adjacent = new Uint8ClampedArray(9*9*4);
  for (let y=0;y<9;y++) for (let x=0;x<9;x++) {
    const v = x>0 && x<8 && y>0 && y<8 ? (x<4 ? 150 : 170) : 30;
    adjacent.set([v,v,v,255], (y*9+x)*4);
  }
  adjacent.set([160,160,160,255], 40*4);
  const a = {x:2,y:2,target:'#969696'}, b = {x:6,y:2,target:'#aaaaaa'};
  const adjacentPick = (seeds, materialWeights, extra={}) => buildConnectedSelectionAsync(adjacent,9,9,
    {target:seeds[0].target,seeds,tolerance:0,coverage:0,materialWeights,...extra});
  const together = await adjacentPick([a,b]);
  assert.equal(together.materialWeights[40],0);
  for (const [first,last] of [[a,b],[b,a]]) {
    const part = await adjacentPick([first]);
    const joined = await adjacentPick([last],part.materialWeights,{materialReferenceY:part.paintReferenceY});
    assert.equal(joined.paintWeights[40],0);
    assert.equal(joined.materialWeights[40],0);
    assert.equal(joined.paintReferenceY,part.paintReferenceY);
    for (const protection of ['exclusion','region','alpha']) {
      const exclusionMask = new Uint8Array(81), regionMask = new Uint8Array(81).fill(1);
      if (protection === 'exclusion') exclusionMask[40]=1;
      if (protection === 'region') regionMask[40]=0;
      if (protection === 'alpha') adjacent[40*4+3]=7;
      const protectedJoin = await adjacentPick([last],part.materialWeights,{exclusionMask,regionMask,restrict:true});
      assert.equal(protectedJoin.paintWeights[40],0);
      adjacent[40*4+3]=255;
    }
  }

  const originalData = Uint8ClampedArray.of(175, 175, 175, 255, 175, 175, 175, 255, 20, 30, 40, 255);
  const current = originalData.slice();
  const weights = Uint8Array.of(255, 127, 0);
  const opts = { mode: 'paint', paintReferenceY: 175, originalData, collect: true };
  const apply = target => selectiveColorTransfer(current, 3, 1, weights, target, '#808080', opts);
  const first = apply('#bbbbbb');
  assert.equal(first.count, 2);
  assert.deepEqual([...first.old], [0xafafaf, 0xafafaf]);
  assert.deepEqual([...first.new], [0x808080, 0x989898]);
  assert.equal(apply('#eeeeee').count, 0);
  assert.deepEqual([...current], [128, 128, 128, 255, 152, 152, 152, 255, 20, 30, 40, 255]);

  const large = 1500;
  const largeImage = new Uint8ClampedArray(large * large * 4).fill(175);
  let cancelled = false;
  const pending = buildConnectedSelectionAsync(largeImage, large, large, {
    target: '#afafaf', seeds: [{ x: 0, y: 0 }], isCancelled: () => cancelled
  });
  setTimeout(() => { cancelled = true; }, 0);
  assert.equal(await pending, null);
  console.log('material holes unit tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
