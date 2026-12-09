/* Offline search and Euclidean CIE76 in sRGB / D65. */
const PaintMatch = (() => {
  'use strict';
  const fold = value => String(value || '').normalize('NFKC').trim().toLowerCase();

  function search(paints, query, line = '', finish = '') {
    const term = fold(query);
    const matches = paints.filter(paint => (!line || line === paint.line) &&
      (!finish || finish === paint.finish || finish === paint.gloss) &&
      (!term || fold(paint.code).includes(term) || fold(paint.name).includes(term)));
    return matches.sort((a, b) => Number(fold(b.code) === term) - Number(fold(a.code) === term));
  }

  function lab(hex) {
    const match = typeof hex === 'string' && /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!match) return null;
    const [r, g, b] = [0, 2, 4].map(start => {
      const v = parseInt(match[1].slice(start, start + 2), 16) / 255;
      return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    });
    const f = v => v > (6 / 29) ** 3 ? Math.cbrt(v) : v / (3 * (6 / 29) ** 2) + 4 / 29;
    const x = f((.4124564 * r + .3575761 * g + .1804375 * b) / .95047);
    const y = f(.2126729 * r + .7151522 * g + .0721750 * b);
    const z = f((.0193339 * r + .1191920 * g + .9503041 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }

  function nearest(paints, hex, limit = 3) {
    const target = lab(hex);
    if (!target) return [];
    const scored = [];
    for (const paint of paints) {
      const sample = lab(paint.hex);
      if (sample) scored.push({ paint, delta: Math.hypot(...sample.map((v, i) => v - target[i])) });
    }
    return scored.sort((a, b) => a.delta - b.delta).slice(0, limit);
  }

  return { search, nearest };
})();
