'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const metadata = vm.createContext({});
vm.runInContext(source('js/paint-library.js') + '\nglobalThis.library = PaintLibrary;', metadata);
vm.runInContext(source('js/paint-match.js') + '\nglobalThis.match = PaintMatch;', metadata);
// RGBA baseline measured on ced7085 (pre-removal filter), white armor and mid-gray.
const cases = [
  ['C1', '#FFFFFF', '#F9F9F9', '#F7F7F7'],
  ['C2', '#231F20'], ['C3', '#ED1C24'], ['C4', '#FDDD04'], ['C5', '#2056AE'],
  ['C6', '#0E612E'], ['C9', '#D7AB1E'], ['C33', '#231F20'],
  ['H58', '#A8A221'], ['#101354', '#101354']
];
for (const name of ['js/color-range-recolor.js', 'js/desktop/color-range-recolor.js']) {
  const ctx = vm.createContext({ performance, setTimeout, clearTimeout });
  vm.runInContext(source(name), ctx);
  const render = (source, paint, options) => {
    const pixel = Uint8ClampedArray.of(source, source, source, 255);
    ctx.ColorRangeRecolor.selectiveColorTransfer(pixel, 1, 1, Uint8Array.of(255), source * 0x010101, paint,
      { referenceSpace: 'photo', ...options });
    return Buffer.from(pixel);
  };
  for (const [code, swatch, white = swatch, gray = swatch] of cases) {
    const hex = code.startsWith('#') ? code : metadata.library.get(code).hex;
    assert.equal(hex, swatch, code + ' catalog HEX');
    const values = [[243, white], [128, gray]].map(([src, expected]) => {
      const rgba = render(src, hex, { mode: 'color-filter', filterExposure: 0 });
      assert.deepEqual(rgba, Buffer.from(expected.slice(1) + 'FF', 'hex'), code + ' matches baseline RGBA');
      assert.deepEqual(render(src, hex, { filterExposure: 0 }), rgba, 'filter is the default');
      assert.deepEqual(render(src, hex, { mode: 'paint', filterExposure: 0 }), rgba, 'retired mode still uses the filter');
      const actual = '#' + rgba.subarray(0, 3).toString('hex');
      const delta = metadata.match.nearest([{ hex: actual }], hex)[0].delta;
      assert.ok(code === 'C1' ? delta <= 2.8 : delta === 0);
      return delta.toFixed(4);
    });
    console.log('%s %s DeltaE76 (white / gray): %s', name, code, values.join(' / '));
  }
}
