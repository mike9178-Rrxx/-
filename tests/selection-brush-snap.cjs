'use strict';

const assert = require('node:assert/strict');
require('../js/color-range-recolor.js');
require('../js/recolor-edge-brush.js');

const W = 128, H = 120, radius = 9;
function fixture(isPaint, equalTone = false) {
  const data = new Uint8ClampedArray(W * H * 4), gray = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x;
    const color = isPaint(x + .5, y + .5) ? [223, 177, 27] : equalTone ? [165, 183, 147] : [49, 53, 66];
    data.set([...color, 255], p * 4);
    gray[p] = Math.round(.299 * color[0] + .587 * color[1] + .114 * color[2]);
  }
  return { data, gray, width: W, height: H, radius, limit: 2, selection: () => 0 };
}

const line = fixture((x,y) => y < 55, true);
function compare(label, input, steps) {
  let off = 0, on = 0;
  for (const [from, to, expectedNormal, distance] of steps) {
    const motion = { x:to.x-from.x, y:to.y-from.y };
    const result = PhotoEdgeBrush.segment(input, from, to, motion);
    off += Math.abs(radius - distance);
    assert.ok(result?.mark, label + ' has continuous supported edge feedback');
    const [nx,ny] = expectedNormal;
    const sx = (distance + .7) * nx, sy = (distance + .7) * ny;
    const err = Math.abs(result(.5,sx,sy,distance+.7) + .7);
    on += err;
    assert.ok(err < 1.3, label + ': clipped coverage follows the actual boundary, error ' + err.toFixed(3));
  }
  const average = on / steps.length;
  console.log(label + ' average rim error (px): ' + (off / steps.length).toFixed(3) + ' -> ' + average.toFixed(3));
  assert.ok(average < 1);
}
const pts = (x,y) => ({x,y});
compare('Equal-luma chromatic straight edge', line, [
  [pts(25,50),pts(33,50),[0,1],5], [pts(33,50),pts(41,50.7),[0,1],4.65],
  [pts(41,50.7),pts(48,50),[0,1],4.65]
]);
const circle = fixture((x,y) => Math.hypot(x-60,y-61) < 37);
const curved = [];
for (let i=0;i<11;i++) {
  const u=(i/10-.5)*1.7, du=.06, r=31;
  curved.push([pts(60+r*Math.cos(u-du),61+r*Math.sin(u-du)),pts(60+r*Math.cos(u+du),61+r*Math.sin(u+du)),
    [Math.cos(u),Math.sin(u)],37-r*Math.cos(du)]);
}
compare('Arc with changing tangent', circle, curved);
const angle = fixture((x,y) => x < 76 && y < 60);
compare('Right angle, before and after turning', angle, [
  [pts(43,55),pts(53,55),[0,1],5], [pts(53,55),pts(63,55),[0,1],5],
  [pts(71,47),pts(71,38),[1,0],5], [pts(71,38),pts(71,30),[1,0],5]
]);
const corner = PhotoEdgeBrush.segment(angle,pts(65,55),pts(74,55),{x:9,y:0});
assert.ok(corner(1,3,3,Math.hypot(3,3)) < 0, 'the forward end of a stroke cannot round over the other side of a real corner');
assert.ok(corner(1,1,4,Math.hypot(1,4)) > .45, 'the last full paint pixel at the corner remains selected');
const tap = PhotoEdgeBrush.segment(angle,pts(72,54),pts(72,54),null);
assert.ok(tap(0,5,2,Math.hypot(5,2)) < 0 && tap(0,1,7,Math.hypot(1,7)) < 0, 'a first tap near an L clips both outside rims');
const distant = PhotoEdgeBrush.segment(line,pts(25,40),pts(35,40),{x:10,y:0});
assert.ok(distant?.mark && distant.expansion > 4.5, 'finds a reliable edge 15px from a diameter-18 stroke, beyond old 2px rim search');
assert.ok(Math.abs(distant(.5,0,15.7,15.7)+.7)<1, 'outward snap reaches the boundary without overshooting');
const seam = fixture((_x,y) => y < 54 || y >= 56);
assert.equal(PhotoEdgeBrush.segment(seam,pts(25,50),pts(36,50),{x:11,y:0}),null,'does not mistake a narrow groove for an outside edge');
const solid = fixture(()=>true);
assert.equal(PhotoEdgeBrush.segment(solid,pts(34,34),pts(40,34),{x:6,y:0}),null,'ordinary brush width on an unbroken face');
