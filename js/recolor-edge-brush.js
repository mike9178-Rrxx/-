/* Refine the outside rim of a moving photo selection brush in image space. */
(function (global) {
  'use strict';

  function sample(gray, width, x, y) {
    // Pixel centres have coordinates (x+.5,y+.5) in the brush rasterizer.
    x -= .5; y -= .5;
    const ix = Math.floor(x), iy = Math.floor(y), p = iy * width + ix;
    const fx = x - ix, fy = y - iy;
    const top = gray[p] + fx * (gray[p + 1] - gray[p]);
    const bottom = gray[p + width] + fx * (gray[p + width + 1] - gray[p + width]);
    return top + fy * (bottom - top);
  }

  // Locate a persistent step across the expected rim. A dark groove (down
  // and back up), two nearby steps or a gradual shading ramp are ambiguous.
  function crossing(line, limit) {
    const a = (line[0] + line[1] + line[2]) / 3;
    const b = (line[10] + line[11] + line[12]) / 3;
    const contrast = Math.abs(b - a), sign = b > a ? 1 : -1;
    if (contrast < 22) return null;
    let travel = 0, lo = null, mid = null, hi = null;
    for (let i = 1; i < line.length; i++) {
      const before = sign * (line[i-1] - a), after = sign * (line[i] - a);
      travel += Math.abs(after - before);
      if (after <= before) continue;
      const at = fraction => i - 7 + (fraction * contrast - before) / (after - before);
      if (lo === null && before <= contrast * .2 && after >= contrast * .2) lo = at(.2);
      if (mid === null && before <= contrast * .5 && after >= contrast * .5) mid = at(.5);
      if (hi === null && before <= contrast * .8 && after >= contrast * .8) hi = at(.8);
    }
    if (lo === null || mid === null || hi === null || hi - lo > 2.8 ||
        travel > contrast + Math.max(16, contrast * .48) || Math.abs(mid) > limit) return null;
    return { offset: mid, sign };
  }

  function supportedRim(options, x, y, tx, ty, nx, ny, line) {
    const {gray, width, height, radius, limit, selection} = options;
    const cx = x + nx * radius, cy = y + ny * radius;
    if (cx < 11 || cy < 11 || cx > width - 11 || cy > height - 11) return null;
    const at = distance => Math.floor(cy + ny * distance) * width + Math.floor(cx + nx * distance);
    // Established solid coverage on both sides is poor evidence of the
    // outside of a part. In an empty gap the photograph can still provide it.
    const inward = selection(at(-4)), outward = selection(at(4));
    if (options.erase ? inward < 32 && outward < 32 : inward > 223 && outward > 223) return null;
    const scans = [];
    for (const along of [-3.5, 0, 3.5]) {
      for (let i = 0; i < 13; i++) {
        line[i] = sample(gray, width, cx + along * tx + (i - 6) * nx, cy + along * ty + (i - 6) * ny);
      }
      const edge = crossing(line, along ? limit + 1.25 : limit);
      if (!edge || (scans.length && edge.sign !== scans[0].sign)) return null;
      scans.push(edge);
    }
    const [left, center, right] = scans.map(edge => edge.offset);
    if (Math.abs(left - right) > 2.4 || Math.abs(center - (left + right) / 2) > .7) return null;
    // A correctly aimed antialiased rim already covers part of the optical
    // transition. Move only the excess beyond three quarters of a source
    // pixel, so JPEG subpixel phase cannot drag paint across the edge.
    return Math.sign(center) * Math.max(0, Math.abs(center) - limit * .375);
  }

  function segment(options, from, to, direction) {
    const length = Math.hypot(direction.x, direction.y);
    if (!length || options.limit <= 0 || !options.gray) return null;
    const tx = direction.x / length, ty = direction.y / length, nx = -ty, ny = tx;
    const dx = to.x - from.x, dy = to.y - from.y;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 3));
    const positive = new Float32Array(steps + 1), negative = new Float32Array(steps + 1);
    const line = new Float32Array(13);
    let supported = false;
    for (let i = 0; i <= steps; i++) {
      const x = from.x + dx * i / steps, y = from.y + dy * i / steps;
      const left = supportedRim(options, x, y, tx, ty, nx, ny, line);
      const right = supportedRim(options, x, y, tx, ty, -nx, -ny, line);
      if ((left === null) === (right === null)) continue;
      positive[i] = left; negative[i] = right; supported = true;
    }
    if (!supported) return null;
    return function adjust(t, sx, sy, distance) {
      const dot = nx * sx + ny * sy;
      // Preserve round caps facing along the stroke as well as its middle.
      const taper = Math.min(1, Math.max(0, (Math.abs(dot) / Math.max(.5, distance) - .65) / .35));
      const offsets = dot >= 0 ? positive : negative, u = t * steps, i = Math.min(steps - 1, Math.floor(u));
      return taper * (offsets[i] + (offsets[i+1] - offsets[i]) * (u - i));
    };
  }

  global.PhotoEdgeBrush = { segment };
})(typeof window !== 'undefined' ? window : globalThis);
